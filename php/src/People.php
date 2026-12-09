<?php

declare(strict_types=1);

namespace Cortad;

/**
 * What Identify said of each person, laid on their later turns, each call's traits over the ones before.
 * ponytail: at least the Limits::PEOPLE people identified last, in two generations, as the npm package
 * keeps them: a person identified joins the young one, and when it fills the old one is dropped whole.
 *
 * @internal
 */
final class People
{
    /** @var array<string, array<string, mixed>> */
    private static array $young = [];
    /** @var array<string, array<string, mixed>> */
    private static array $old = [];

    /** @param array<string, mixed> $traits */
    public static function keep(string $user, array $traits): void
    {
        self::$young[$user] = self::plain($traits) + (self::traitsOf($user) ?? []);
        if (count(self::$young) >= Limits::PEOPLE) {
            [self::$old, self::$young] = [self::$young, []];
        }
    }

    /** @return array<string, mixed>|null */
    public static function traitsOf(string $user): ?array
    {
        return self::$young[$user] ?? self::$old[$user] ?? null;
    }

    public static function reset(): void
    {
        self::$young = [];
        self::$old = [];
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
