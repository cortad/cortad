<?php

declare(strict_types=1);

namespace Cortad;

/** @internal The same limits every Cortad runtime keeps (RUNTIMES.md). */
final class Limits
{
    public const CALL = 4 << 20;
    public const HELD = 64 << 20;
    public const DELIVERED = 128 << 10;
    public const BODY = 256 << 10;
    public const CALLS = 64;
    public const STEPS = 200;
    public const ID = 200;
    public const PEOPLE = 10_000;
    public const TRAIT_DEPTH = 4;
    public const BATCH_TURNS = 50;
    public const BATCH_BYTES = 8 << 20;
    public const QUEUED = 10_000;
    public const INFLATED = 16 << 20;
    public const ATTEMPTS = 5;
    public const MOST_BACKOFF = 60;
}
