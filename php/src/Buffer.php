<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Bytes kept up to the buffer's own limit and the process's, remembering that it stopped.
 *
 * @internal
 */
final class Buffer
{
    public string $bytes = '';
    public bool $cut = false;

    private static int $held = 0;

    public function add(string $part, int $most): void
    {
        if ($part === '') {
            return;
        }
        $room = $most - strlen($this->bytes);
        if ($room <= 0) {
            $this->cut = true;

            return;
        }
        if (strlen($part) > $room) {
            $part = substr($part, 0, $room);
            $this->cut = true;
        }
        if (self::$held + strlen($part) > Limits::HELD) {
            $this->cut = true;

            return;
        }
        self::$held += strlen($part);
        $this->bytes .= $part;
    }

    /** Hands the bytes over and gives their room back. */
    public function take(): string
    {
        $out = $this->bytes;
        self::$held -= strlen($out);
        $this->bytes = '';

        return $out;
    }

    public static function held(): int
    {
        return self::$held;
    }

    public static function reset(): void
    {
        self::$held = 0;
    }
}
