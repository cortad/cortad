<?php

declare(strict_types=1);

namespace Cortad;

/**
 * What Identify said of each person, laid on their later turns.
 * ponytail: the people identified last, up to Limits::PEOPLE; past that the table starts again.
 *
 * @internal
 */
final class People
{
    /** @var array<string, array<string, mixed>> */
    private static array $traits = [];

    /** @param array<string, mixed> $traits */
    public static function keep(string $user, array $traits): void
    {
        if (count(self::$traits) >= Limits::PEOPLE) {
            self::$traits = [];
        }
        self::$traits[$user] = self::plain($traits);
    }

    /** @return array<string, mixed>|null */
    public static function traitsOf(string $user): ?array
    {
        return self::$traits[$user] ?? null;
    }

    public static function reset(): void
    {
        self::$traits = [];
    }

    /**
     * Plain values only: what survives being written as JSON, nothing an object could carry out. A
     * number JSON cannot hold (NAN, INF) and anything nested deeper than a trait should be is left out.
     */
    private static function plain(array $values, int $depth = 0): array
    {
        $kept = [];
        foreach ($values as $name => $value) {
            if (is_float($value) && !is_finite($value)) {
                continue;
            }
            if (is_scalar($value) || $value === null) {
                $kept[(string) $name] = $value;
            } elseif (is_array($value) && $depth < Limits::TRAIT_DEPTH) {
                $kept[(string) $name] = self::plain($value, $depth + 1);
            }
        }

        return $kept;
    }
}
