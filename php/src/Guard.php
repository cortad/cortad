<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Keeps a fault of Cortad's own out of the app: the part it happened in stops watching and says so
 * once, and the app's work goes on as if Cortad were not there.
 *
 * @internal
 */
final class Guard
{
    /** @var array<string, true> */
    private static array $off = [];

    /** @var array<string, true> */
    private static array $said = [];

    public static function run(string $part, callable $work, mixed $fallback = null): mixed
    {
        if (isset(self::$off[$part])) {
            return $fallback;
        }
        try {
            return $work();
        } catch (\Throwable $fault) {
            self::$off[$part] = true;
            self::warn($part, "Deming could not watch this app's {$part} ({$fault->getMessage()}); everything else is watched.");

            return $fallback;
        }
    }

    public static function warn(string $kind, string $message): void
    {
        if (!isset(self::$said[$kind])) {
            self::$said[$kind] = true;
            error_log('cortad: ' . $message);
        }
    }

    public static function reset(): void
    {
        self::$off = self::$said = [];
    }
}
