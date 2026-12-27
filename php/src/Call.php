<?php

declare(strict_types=1);

namespace Cortad;

/**
 * A model call as it crossed the network.
 *
 * @internal
 */
final class Call
{
    private const ENDS = ['[DONE]', 'message_stop', 'response.completed', 'response.incomplete', 'response.failed', '"finishReason"', '"finish_reason":"', '"done":true', 'stream-end', 'message-end'];

    public int $first = 0;
    public int $end = 0;
    public int $status = 0;
    public string $type = '';
    public string $encoding = '';
    public readonly Buffer $sent;
    public readonly Buffer $got;

    /** @var array{name: string, message: string}|null */
    public ?array $failure = null;
    public bool $done = false;

    public function __construct(public readonly string $host, public readonly string $path, public readonly int $start)
    {
        $this->sent = new Buffer();
        $this->got = new Buffer();
    }

    public function receive(string $bytes): void
    {
        if ($bytes !== '' && $this->first === 0) {
            $this->first = Clock::ms();
        }
        if (!$this->done) {
            $this->got->add($bytes, Limits::CALL);
        }
    }

    public function fail(string $name, string $message): void
    {
        $this->failure ??= ['name' => $name, 'message' => $message];
    }

    /** Ends the call; false when it had already ended. */
    public function finish(): bool
    {
        if ($this->done) {
            return false;
        }
        $this->done = true;
        $this->end = Clock::ms();

        return true;
    }

    /**
     * The app closing the body. An SDK stops reading at its stream's last event and a JSON decoder at
     * the value's end, so a body closed before its end was cut short only when what came holds no end
     * of its own.
     */
    public function closedBeforeItsEnd(): void
    {
        if (!$this->done && $this->failure === null && $this->status < 400 && !self::complete($this->got->bytes, $this->type)) {
            $this->fail('AbortError', 'the response was closed before its end');
        }
    }

    public static function complete(string $got, string $type): bool
    {
        if (str_contains($type, 'json') && !str_contains($type, 'ndjson')) {
            json_decode($got);
            if (json_last_error() === JSON_ERROR_NONE) {
                return true;
            }
        }
        $tail = substr($got, -2048);
        foreach (self::ENDS as $end) {
            if (str_contains($tail, $end)) {
                return true;
            }
        }

        return false;
    }
}
