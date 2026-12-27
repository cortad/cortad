<?php

declare(strict_types=1);

namespace Cortad\Tests\Budget;

/** Nanoseconds an operation takes, the fastest of several rounds so that a busy moment does not count. */
final class Bench
{
    private const ROUNDS = 9;

    /**
     * @param \Closure(int): void $operation does the work $times times
     */
    public static function nanos(\Closure $operation, int $times): float
    {
        $operation(max(1, intdiv($times, 10)));
        $best = INF;
        for ($round = 0; $round < self::ROUNDS; $round++) {
            $start = hrtime(true);
            $operation($times);
            $best = min($best, (hrtime(true) - $start) / $times);
        }

        return $best;
    }

    /** @return array{float, float} the work with Cortad and the same work bare, rounds interleaved */
    public static function pair(\Closure $with, \Closure $bare, int $times): array
    {
        $with(max(1, intdiv($times, 10)));
        $bare(max(1, intdiv($times, 10)));
        $bestWith = $bestBare = INF;
        for ($round = 0; $round < self::ROUNDS; $round++) {
            $start = hrtime(true);
            $with($times);
            $bestWith = min($bestWith, (hrtime(true) - $start) / $times);
            $start = hrtime(true);
            $bare($times);
            $bestBare = min($bestBare, (hrtime(true) - $start) / $times);
        }

        return [$bestWith, $bestBare];
    }
}
