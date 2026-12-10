<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

/** What Cortad's API reads from a turn, checked as go/sdktest does: both calls, the model, the question and the answer. */
trait ReadsTurns
{
    // A static property where a constant would do: traits hold constants only from PHP 8.2.
    private static string $asked = 'Is my claim open?';

    /** @param list<array<string, mixed>> $turns as the API read them */
    private function assertRead(array $turns, string $model, string $conversation, string $user): void
    {
        $this->assertCount(1, $turns);
        $turn = $turns[0];
        $this->assertCount(2, $turn['calls'], 'the whole call and the streamed one');
        foreach ($turn['calls'] as $i => $call) {
            $this->assertSame($model, $call['model'], "call {$i}");
            $this->assertStringContainsString('Your claim', json_encode($call['output']), "call {$i}");
            $this->assertNull($call['error'] ?? null, "call {$i}");
        }
        $this->assertSame(self::$asked, $turn['input']);
        $this->assertSame('Your claim is open.', $turn['output']);
        $this->assertSame(Sink::digest('conversation', $conversation), $turn['conversation']);
        $this->assertSame(Sink::digest('user', $user), $turn['user']);
    }
}
