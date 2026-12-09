<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Keeps a copy of what the app writes to the person once its first model call began. The output
 * buffer is opened with the request, below any buffer the app starts later, so the app's own
 * ob_get_clean() and ob_end_clean() still take their own buffers, and it passes each write on as it
 * came, so streaming and flushing behave as they would without it.
 *
 * @internal
 */
final class Delivery
{
    private static ?Turn $turn = null;

    /**
     * When php.ini's output_buffering holds the only buffer, the tap takes its place with its chunk
     * size, so the app's ob_flush() still reaches the person; anything written so far goes back in.
     * Otherwise the tap passes every write on at once.
     */
    public static function watch(Turn $turn): void
    {
        if (self::$turn !== null && !self::$turn->queued) {
            return;
        }
        self::$turn = $turn;
        $default = ob_list_handlers() === ['default output handler'] && self::iniBuffers();
        $chunk = $default ? (int) (ob_get_status()['chunk_size'] ?? 0) : 1;
        $written = $default ? (string) ob_get_clean() : '';
        ob_start([self::class, 'tap'], $chunk);
        echo $written;
    }

    /** Whether php.ini's output_buffering opened the request's first buffer; a buffer anyone else opened stays theirs. */
    private static function iniBuffers(): bool
    {
        $setting = strtolower((string) ini_get('output_buffering'));

        return $setting === 'on' || (int) $setting > 0;
    }

    /** Forgets the turn being copied, between tests; the output buffers are the caller's to close. */
    public static function reset(): void
    {
        self::$turn = null;
    }

    /** Takes the buffer away at the turn's end, when it is still the app's top one. */
    public static function stop(Turn $turn): void
    {
        if (self::$turn !== $turn) {
            return;
        }
        if ((ob_list_handlers()[ob_get_level() - 1] ?? '') === self::class . '::tap') {
            ob_end_flush();
        }
        self::$turn = null;
    }

    /** Returns what it was given: returning false would pass this write on but switch the buffer off. */
    public static function tap(string $chunk): string
    {
        $turn = self::$turn;
        if ($turn !== null && $turn->answering && $chunk !== '') {
            try {
                $turn->deliver($chunk);
            } catch (\Throwable) {
                // An output buffer must never throw into the app; the copy is simply short.
            }
        }

        return $chunk;
    }

    public static function type(): string
    {
        foreach (headers_list() as $header) {
            if (stripos($header, 'content-type:') === 0) {
                return trim(substr($header, 13));
            }
        }

        return (string) ini_get('default_mimetype');
    }
}
