<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

/** Cortad's API answering each delivery only after a delay, to show when a worker sends. */
final class SlowCortad
{
    /** @var resource */
    private $process;
    public readonly string $origin;

    public function __construct(int $delayMs)
    {
        $this->process = proc_open(['node', __DIR__ . '/slow-cortad.mjs'], [1 => ['pipe', 'w'], 2 => STDERR], $pipes, null, ['DELAY_MS' => (string) $delayMs, 'PATH' => (string) getenv('PATH')]);
        $this->origin = trim((string) fgets($pipes[1]));
    }

    /** @return list<array{arrived: int, answered: int}> */
    public function arrivals(): array
    {
        return json_decode((string) file_get_contents($this->origin . '/__arrivals'), true, 512, JSON_THROW_ON_ERROR);
    }

    public function stop(): void
    {
        proc_terminate($this->process);
        proc_close($this->process);
    }
}
