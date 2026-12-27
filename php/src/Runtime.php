<?php

declare(strict_types=1);

namespace Cortad;

/**
 * The process's one Cortad: whether it is on, the request turn that is open, the model calls made
 * outside any request, and the turns waiting to be sent. Nothing lives longer than PHP keeps it, so
 * under PHP-FPM each request has its own and a worker's next request starts clean.
 *
 * @internal
 */
final class Runtime
{
    private static ?self $instance = null;

    private ?Wire $wire = null;
    private bool $refused = false;
    private int $lookAt = 0;
    private bool $armed = false;
    private ?Turn $current = null;

    /** @var array<int, Turn> model calls made outside any request, still open */
    private array $standalone = [];

    /** @var list<Turn> */
    private array $ready = [];

    private string $ambientUser = '';
    private string $ambientConversation = '';

    public static function get(): self
    {
        return self::$instance ??= new self();
    }

    /** Puts everything back as a process starts, between tests. */
    public static function reset(): void
    {
        self::$instance = null;
        Guard::reset();
        Buffer::reset();
        Delivery::reset();
        People::reset();
    }

    /**
     * The way out, once Deming is on. A missing key is looked for again a second later, so an app that
     * loads its .env after starting is still seen; a wrong key or address is said once and stays off.
     */
    public function wire(): ?Wire
    {
        if ($this->wire !== null || $this->refused) {
            return $this->wire;
        }
        $now = hrtime(true);
        if ($now < $this->lookAt) {
            return null;
        }
        $this->lookAt = $now + 1_000_000_000;
        $key = Settings::env('CORTAD_API_KEY');
        if ($key === '' || Settings::truthy(Settings::env('CORTAD_DISABLED'))) {
            return null;
        }
        if (!str_starts_with($key, Settings::KEY_PREFIX) || strlen($key) < strlen(Settings::KEY_PREFIX) + 8) {
            return $this->refuse('CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.');
        }
        $api = Settings::api(Settings::env('CORTAD_URL'));
        if ($api === null) {
            return $this->refuse('CORTAD_URL is not Cortad, so Deming is off.');
        }

        return $this->wire = new Wire($api . '/v1/turns', $key, Settings::release(), Settings::health());
    }

    /**
     * Opens the turn for the request being served; a request already open stays the turn.
     *
     * @param \Closure(): Inbound $inbound
     */
    public function open(\Closure $inbound): void
    {
        if ($this->current !== null || $this->wire() === null) {
            return;
        }
        Guard::run('incoming requests', function () use ($inbound): void {
            $this->current = Turn::request($inbound);
            Delivery::watch($this->current);
            $this->adopt($this->current);
            $this->arm();
        });
    }

    /** The turn a model call or another request belongs to, if any. */
    public function turnFor(bool $model): ?Turn
    {
        if ($this->current?->live()) {
            return $this->current;
        }
        if (!$model) {
            return null;
        }
        $turn = Turn::standalone();
        $this->adopt($turn);
        $this->standalone[spl_object_id($turn)] = $turn;
        $this->arm();

        return $turn;
    }

    public function identify(string $user): void
    {
        $turn = $this->current;
        if ($turn !== null) {
            [$turn->user, $turn->userSource] = [$user, 'app'];
        } else {
            $this->ambientUser = $user;
        }
    }

    /**
     * Words masked anywhere in the open request's turn. While Deming is on, each way they can go unmasked
     * is said once.
     *
     * @param array<mixed> $phrases
     */
    public function hide(array $phrases): void
    {
        if ($this->wire() === null) {
            return;
        }
        $turn = $this->current;
        if ($turn === null) {
            Guard::warn('hide outside', 'hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.');
        } elseif ($turn->queued) {
            Guard::warn('hide late', "hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.");
        } elseif (!Health::hide($turn->hidden, $phrases)) {
            Guard::warn('hide limits', 'hide holds at most 100 phrases of 200 characters; the rest are not masked.');
        }
    }

    /** The user the app's own sign-in resolved for the open request: its person, unless the app named one. */
    public function signedIn(string $user): void
    {
        $turn = $this->current;
        if ($turn !== null && $turn->user === '' && $user !== '') {
            [$turn->user, $turn->userSource] = [$user, 'request'];
        }
    }

    public function conversation(string $id): void
    {
        $turn = $this->current;
        if ($turn !== null) {
            [$turn->conversation, $turn->conversationSource] = [$id, 'app'];
        } else {
            $this->ambientConversation = $id;
        }
    }

    /**
     * A finished turn waits for the send, which PHP cannot make from a thread of its own: a request's
     * goes after its response, the rest at exit or at flush(), never on the app's path. Past the
     * waiting limit the oldest is dropped and counted.
     */
    public function ready(Turn $turn): void
    {
        unset($this->standalone[spl_object_id($turn)]);
        $this->ready[] = $turn;
        if (count($this->ready) > Limits::QUEUED) {
            array_shift($this->ready)->release();
            $this->wire?->lose(1);
        }
    }

    /** Ends a job in a process that serves many: what it named is forgotten, and what it made is sent. */
    public function flush(): void
    {
        $this->ambientUser = $this->ambientConversation = '';
        $this->send();
    }

    /** Ends the open request's turn; the status is the response's, or PHP's own when not given. */
    public function finish(?int $status = null, ?array $failure = null): void
    {
        $turn = $this->current;
        if ($turn === null) {
            return;
        }
        $this->current = null;
        $this->ambientUser = $this->ambientConversation = '';
        Guard::run('incoming requests', static fn () => $turn->close($status ?? (http_response_code() ?: 200), $failure));
    }

    /** Sends every finished turn. */
    public function send(): void
    {
        $turns = $this->ready;
        $this->ready = [];
        $wire = $this->wire();
        if ($turns === [] && !$wire?->waiting()) {
            return;
        }
        if ($wire === null) {
            array_map(static fn (Turn $turn) => $turn->release(), $turns);

            return;
        }
        Guard::run('sending', static fn () => $wire->deliver($turns));
        if ($wire->refused) {
            $this->wire = null;
            $this->refuse('the API key was refused, so Deming is off until the app restarts with a valid CORTAD_API_KEY.');
        }
    }

    /** Ends what is still open and sends it, for a request that ended without telling us. */
    public function settle(?int $status = null, ?array $failure = null): void
    {
        $this->finish($status, $failure);
        foreach ($this->standalone as $turn) {
            Guard::run('incoming requests', static fn () => $turn->abandonUnfinished());
        }
    }

    /** Runs after every shutdown function the app registered, as the last of them. */
    public static function last(): void
    {
        $runtime = self::get();
        Guard::run('incoming requests', static fn () => $runtime->settle(null, self::fatal()));
        if ($runtime->ready !== []) {
            self::releaseResponse();
        }
        $runtime->send();
    }

    private function arm(): void
    {
        if (!$this->armed) {
            $this->armed = true;
            register_shutdown_function(static fn () => register_shutdown_function([self::class, 'last']));
        }
    }

    private function adopt(Turn $turn): void
    {
        if ($this->ambientUser !== '') {
            [$turn->user, $turn->userSource] = [$this->ambientUser, 'app'];
        }
        if ($this->ambientConversation !== '') {
            [$turn->conversation, $turn->conversationSource] = [$this->ambientConversation, 'app'];
        }
    }

    private function refuse(string $why): ?Wire
    {
        $this->refused = true;
        Guard::warn($why, $why);

        return null;
    }

    /** The person's response is finished before the send begins, wherever PHP can say so. */
    private static function releaseResponse(): void
    {
        if (PHP_SAPI === 'fpm-fcgi' && function_exists('fastcgi_finish_request')) {
            fastcgi_finish_request();
        }
    }

    /** @return array{name: string, message: string}|null */
    private static function fatal(): ?array
    {
        $error = error_get_last();
        $fatal = [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR, E_USER_ERROR, E_RECOVERABLE_ERROR];
        if ($error === null || !in_array($error['type'], $fatal, true)) {
            return null;
        }

        return ['name' => 'FatalError', 'message' => Mask::scrub(substr($error['message'], 0, 500))];
    }
}
