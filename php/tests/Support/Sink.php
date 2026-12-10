<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

/**
 * The stand-in server the other runtimes' tests use (test/serve.mjs): Cortad's API, which checks each
 * delivery's signature and reads its raw turns as the API does, and each provider's, answering in the
 * shape its SDKs parse.
 */
final class Sink
{
    public const KEY = 'ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx';

    /** What the app's id for a person or a conversation leaves as: an HMAC keyed with the API key. */
    public static function digest(string $kind, string $id): string
    {
        return hash_hmac('sha256', "cortad:{$kind}:{$id}", self::KEY);
    }

    private static string $origin = '';

    public static function start(): void
    {
        $process = proc_open(['node', dirname(__DIR__, 3) . '/test/serve.mjs'], [1 => ['pipe', 'w'], 2 => STDERR], $pipes);
        if (!is_resource($process)) {
            throw new \RuntimeException('node test/serve.mjs did not start');
        }
        self::$origin = trim((string) fgets($pipes[1]));
        register_shutdown_function(static function () use ($process): void {
            proc_terminate($process);
            proc_close($process);
        });
    }

    public static function origin(): string
    {
        return self::$origin;
    }

    /** Every delivery this runtime made, as the stand-in kept it. @return list<array<string, mixed>> */
    public static function batches(): array
    {
        $all = json_decode((string) file_get_contents(self::$origin . '/__batches'), true, 512, JSON_THROW_ON_ERROR);

        return array_values(array_filter($all, static fn (array $batch) => str_starts_with($batch['body']['sdk'] ?? '', 'cortad-php/')));
    }

    /** The turns as they crossed the wire. @return list<array<string, mixed>> */
    public static function raw(): array
    {
        return array_merge([], ...array_map(static fn (array $batch) => $batch['body']['raw'] ?? [], self::batches()));
    }

    /** The turns as Cortad's API reads them. @return list<array<string, mixed>> */
    public static function read(): array
    {
        return array_merge([], ...array_map(static fn (array $batch) => $batch['body']['turns'] ?? [], self::batches()));
    }

    /** What the stand-in answers Cortad's deliveries with, from now on. */
    public static function answer(int $status): void
    {
        $context = stream_context_create(['http' => ['method' => 'POST', 'header' => 'Content-Type: application/json', 'content' => json_encode(['cortad' => $status])]]);
        file_get_contents(self::$origin . '/__state', false, $context);
    }

    /** @return list<array<string, mixed>> the turns delivered after the first $before of them */
    public static function since(int $before): array
    {
        return array_slice(self::raw(), $before);
    }

    /** @return list<array<string, mixed>> the same turns, read as Cortad's API reads them */
    public static function readSince(int $before): array
    {
        return array_slice(self::read(), $before);
    }

    /** Waits for the turns to arrive, as a worker sends them after its response. @return list<array<string, mixed>> */
    public static function waitFor(int $before, int $count, float $seconds = 5.0): array
    {
        for ($deadline = microtime(true) + $seconds; microtime(true) < $deadline; usleep(20_000)) {
            if (count($turns = self::since($before)) >= $count) {
                return $turns;
            }
        }
        throw new \RuntimeException(count(self::since($before)) . " turns arrived, wanted {$count}");
    }
}
