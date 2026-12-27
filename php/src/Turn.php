<?php

declare(strict_types=1);

namespace Cortad;

/**
 * One request the app served, or one model call made outside any.
 *
 * @internal
 */
final class Turn
{
    public string $user = '';
    public string $userSource = '';
    public string $conversation = '';
    public string $conversationSource = '';
    public string $visit = '';
    public int $status = 0;
    public int $end = 0;
    public bool $aborted = false;

    /** @var array{name: string, message: string}|null */
    public ?array $failure = null;

    /** @var list<Call> */
    public array $calls = [];

    /** @var list<array{kind: string, method: string, host: string, path: string, status: int, start: int, end: int}> */
    public array $steps = [];

    public readonly Buffer $delivered;
    public string $deliveredType = '';
    public bool $queued = false;

    /** @var array<string, true> the words Cortad::hide named, kept in the process and never sent */
    public array $hidden = [];

    /** True once the first model call began: what the app writes to the person from here is kept. */
    public bool $answering = false;

    private bool $closed;
    private int $pending = 0;
    private ?string $id = null;

    /** @param \Closure(): Inbound|null $inbound what the request carried, read only if the turn is kept */
    private function __construct(public readonly int $start, private readonly ?\Closure $inbound)
    {
        $this->closed = $inbound === null;
        $this->delivered = new Buffer();
    }

    /** A turn for a request the app is serving; it ends when the request does. */
    public static function request(\Closure $inbound): self
    {
        return new self(Clock::ms(), $inbound);
    }

    /** A model call made outside any request: its turn ends when the call does. */
    public static function standalone(): self
    {
        return new self(Clock::ms(), null);
    }

    public function id(): string
    {
        if ($this->id === null) {
            $b = random_bytes(16);
            $b[6] = chr(ord($b[6]) & 0x0f | 0x40);
            $b[8] = chr(ord($b[8]) & 0x3f | 0x80);
            $h = bin2hex($b);
            $this->id = sprintf('%s-%s-%s-%s-%s', substr($h, 0, 8), substr($h, 8, 4), substr($h, 12, 4), substr($h, 16, 4), substr($h, 20));
        }

        return $this->id;
    }

    /** True while it can take another call: not full, not sent. */
    public function live(): bool
    {
        return !$this->queued && count($this->calls) < Limits::CALLS;
    }

    public function begin(Call $call): bool
    {
        if (!$this->live()) {
            return false;
        }
        $this->calls[] = $call;
        $this->pending++;
        $this->answering = $this->inbound !== null;

        return true;
    }

    public function callEnded(): void
    {
        $this->pending--;
        if ($this->inbound === null) {
            $this->end = Clock::ms();
        }
        $this->sendWhenDone();
    }

    /** @param array{kind: string, method: string, host: string, path: string, status: int, start: int, end: int} $step */
    public function addStep(array $step): void
    {
        if (!$this->queued && count($this->steps) < Limits::STEPS) {
            $this->steps[] = $step;
        }
    }

    /** Keeps what the app wrote to the person once the turn's first model call began. */
    public function deliver(string $chunk): void
    {
        if ($this->queued || !$this->answering) {
            return;
        }
        if ($this->deliveredType === '') {
            $this->deliveredType = Delivery::type();
        }
        if (self::readable($this->deliveredType)) {
            $this->delivered->add($chunk, Limits::DELIVERED);
        }
    }

    /**
     * Ends a request's turn: calls the app left unread end with it, and a turn that called no model
     * is let go.
     *
     * @param array{name: string, message: string}|null $failure
     */
    public function close(int $status, ?array $failure): void
    {
        if ($this->closed) {
            return;
        }
        $this->closed = true;
        $this->end = Clock::ms();
        Delivery::stop($this);
        if ($this->calls === []) {
            $this->release();
            $this->queued = true;

            return;
        }
        $this->status = $status;
        $this->failure = $failure;
        $this->aborted = connection_aborted() === 1;
        if ($this->inbound !== null) {
            Infer::apply($this, ($this->inbound)());
        }
        $this->abandonUnfinished();
    }

    /** Ends every call still open, as a turn that is going away must. */
    public function abandonUnfinished(): void
    {
        foreach ($this->calls as $call) {
            if (!$call->done) {
                $call->closedBeforeItsEnd();
                $call->finish();
                $this->pending--;
            }
        }
        $this->sendWhenDone();
    }

    /** Gives back every byte the turn held, unsent. */
    public function release(): void
    {
        $this->delivered->take();
        foreach ($this->calls as $call) {
            $call->sent->take();
            $call->got->take();
        }
    }

    private function sendWhenDone(): void
    {
        if ($this->closed && $this->pending <= 0 && !$this->queued) {
            $this->queued = true;
            Runtime::get()->ready($this);
        }
    }

    private static function readable(string $type): bool
    {
        $type = strtolower($type);

        return str_starts_with($type, 'text/') || str_contains($type, 'json') || str_contains($type, 'event-stream');
    }
}
