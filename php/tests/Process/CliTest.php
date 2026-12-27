<?php

declare(strict_types=1);

namespace Cortad\Tests\Process;

use Cortad\Tests\Support\Sink;
use Cortad\Tests\Support\SlowCortad;
use PHPUnit\Framework\TestCase;

/** A script with no web server: the turns of its model calls are sent as it ends. */
final class CliTest extends TestCase
{
    /** @return array{string, string} what the script wrote, and its exit status */
    private function execute(string $app, string $cortad): array
    {
        $process = proc_open([PHP_BINARY, __DIR__ . "/../Apps/{$app}.php"], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, null, ['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => $cortad, 'PROVIDER_ORIGIN' => Sink::origin(), 'PATH' => (string) getenv('PATH')]);
        $out = stream_get_contents($pipes[1]);
        $errors = stream_get_contents($pipes[2]);

        return [$out . $errors, (string) proc_close($process)];
    }

    public function testEachCallOutsideARequestIsATurnOfItsOwnSentAtTheEnd(): void
    {
        $before = count(Sink::raw());
        $process = proc_open([PHP_BINARY, __DIR__ . '/../Apps/cli.php'], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, null, ['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin(), 'PROVIDER_ORIGIN' => Sink::origin(), 'PATH' => (string) getenv('PATH')]);
        $out = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
        $this->assertSame(0, proc_close($process));
        $this->assertSame('', $out);

        $turns = Sink::since($before);
        $this->assertCount(2, $turns);
        foreach ($turns as $turn) {
            $this->assertCount(1, $turn['calls']);
            $this->assertSame([Sink::digest('user', 'worker-1'), 'app', Sink::digest('conversation', 'job-9'), 'app', ['plan' => 'pro']], [$turn['user'], $turn['user_source'], $turn['conversation'], $turn['conversation_source'], $turn['properties']]);
            $this->assertArrayNotHasKey('delivered', $turn);
        }
    }

    public function testAWorkerPastOneBatchOfTurnsIsNeverHeldUpByASend(): void
    {
        $slow = new SlowCortad(1500);
        try {
            [$out] = $this->execute('many', $slow->origin);
            $this->assertLessThan(1.0, (float) $out, 'a send ran inside the loop');
            $this->assertCount(2, $slow->arrivals(), '55 turns go as a batch of 50 and a batch of 5, as the process ends');
        } finally {
            $slow->stop();
        }

        $before = count(Sink::raw());
        $this->execute('many', Sink::origin());
        $this->assertCount(55, Sink::since($before));
    }

    public function testAFlushEndsAJobAndWhatItNamedIsNotTheNextJobs(): void
    {
        $before = count(Sink::raw());
        [$out, $status] = $this->execute('jobs', Sink::origin());
        $this->assertSame(['', '0'], [$out, $status]);

        [$one, $two] = Sink::since($before);
        $this->assertSame([Sink::digest('user', 'alice'), Sink::digest('conversation', 'conv-alice-1'), ['plan' => 'pro']], [$one['user'], $one['conversation'], $one['properties']]);
        $this->assertSame([false, false, false], [isset($two['user']), isset($two['conversation']), isset($two['properties'])]);
    }
}
