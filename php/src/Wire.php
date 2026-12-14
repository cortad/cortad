<?php

declare(strict_types=1);

namespace Cortad;

/**
 * The way out of the app: finished turns are encoded, gzipped, signed and posted in batches, after
 * the response. A turn the API could not take yet waits in the process and goes again after 1, 2, 4
 * and 8 seconds (5 attempts); under PHP-FPM a request's process ends first, so it is sent once.
 *
 * @internal
 */
final class Wire
{
    public bool $refused = false;

    /** @var list<string> encoded raw turns */
    private array $waiting = [];
    private int $waitingBytes = 0;
    private int $dropped = 0;
    private int $failures = 0;
    private float $notBefore = 0.0;

    public function __construct(private readonly string $endpoint, private readonly string $key, private readonly string $release, private readonly bool $health = false)
    {
    }

    /** True while a turn the API could not take yet waits to go again. */
    public function waiting(): bool
    {
        return $this->waiting !== [];
    }

    /** Counts turns the process dropped before they reached the wire. */
    public function lose(int $turns): void
    {
        $this->dropped += $turns;
    }

    /** @param list<Turn> $turns */
    public function deliver(array $turns): void
    {
        foreach ($turns as $turn) {
            $json = RawTurn::encode($turn, $this->release, $this->key, $this->health);
            if ($json !== '') {
                $json === null ? $this->lose(1) : $this->wait($json);
            }
        }
        while ($this->waiting !== [] && !$this->refused && microtime(true) >= $this->notBefore) {
            $batch = $this->take();
            $outcome = $this->post($batch);
            if ($outcome === 'retry') {
                $this->retryLater($batch);

                return;
            }
            $this->failures = 0;
            if ($outcome === 'drop') {
                $this->dropped += count($batch);
            }
        }
    }

    private function wait(string $json): void
    {
        $this->waiting[] = $json;
        $this->waitingBytes += strlen($json);
        while (count($this->waiting) > Limits::QUEUED || $this->waitingBytes > Limits::HELD) {
            $this->waitingBytes -= strlen((string) array_shift($this->waiting));
            $this->dropped++;
        }
    }

    /** @return list<string> */
    private function take(): array
    {
        $batch = [];
        $size = 0;
        while ($this->waiting !== [] && count($batch) < Limits::BATCH_TURNS && ($batch === [] || $size + strlen($this->waiting[0]) <= Limits::BATCH_BYTES)) {
            $json = array_shift($this->waiting);
            $size += strlen($json);
            $batch[] = $json;
        }
        $this->waitingBytes -= $size;

        return $batch;
    }

    /** @param list<string> $batch */
    private function retryLater(array $batch): void
    {
        if (++$this->failures >= Limits::ATTEMPTS) {
            $this->dropped += count($batch);
            $this->failures = 0;
            $this->notBefore = microtime(true) + Limits::MOST_BACKOFF;

            return;
        }
        $this->waiting = [...$batch, ...$this->waiting];
        $this->waitingBytes += array_sum(array_map('strlen', $batch));
        $this->notBefore = microtime(true) + min(Limits::MOST_BACKOFF, 2 ** ($this->failures - 1));
    }

    /**
     * Sends one batch.
     *
     * @param list<string> $batch
     *
     * @return 'sent'|'retry'|'drop'
     */
    private function post(array $batch): string
    {
        $dropped = $this->dropped;
        $head = json_encode(['sdk' => 'cortad-php/' . Cortad::VERSION, 'release' => $this->release === '' ? null : $this->release, 'dropped' => $dropped, 'turns' => [], 'signals' => []]);
        $payload = substr((string) $head, 0, -1) . ',"raw":[' . implode(',', $batch) . ']}';
        if (strlen($payload) > Limits::INFLATED) {
            return 'drop';
        }
        $zipped = gzencode($payload);
        if ($zipped === false) {
            return 'drop';
        }
        $headers = ['Content-Type' => 'application/json', 'Content-Encoding' => 'gzip'] + Signature::headers($this->key, $zipped);
        $status = Post::send($this->endpoint, $headers, $zipped);
        if ($status !== null && $status < 300) {
            $this->dropped = max(0, $this->dropped - $dropped);

            return 'sent';
        }
        if ($status === 401 || $status === 403) {
            $this->refused = true;
            $this->waiting = [];
            $this->waitingBytes = 0;

            return 'drop';
        }

        return $status === null || $status === 429 || $status >= 500 ? 'retry' : 'drop';
    }
}
