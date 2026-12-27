<?php

declare(strict_types=1);

namespace Cortad\Tests\Process;

use Cortad\Tests\Support\BuiltIn;
use Cortad\Tests\Support\Fpm;
use Cortad\Tests\Support\Sink;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/** Keeping a copy of what the person receives must leave the app's own output buffering as it was. */
final class OutputBufferTest extends TestCase
{
    /** @return iterable<string, array{string}> */
    public static function buffering(): iterable
    {
        yield 'output_buffering off' => ['0'];
        yield 'output_buffering 4096, as php.ini-production has it' => ['4096'];
    }

    private function fpm(string $buffering): Fpm
    {
        $fpm = new Fpm(['PROVIDER_ORIGIN' => Sink::origin(), 'CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin()], 2, ['output_buffering' => $buffering]);
        $fpm->start();

        return $fpm;
    }

    #[DataProvider('buffering')]
    public function testABufferTheAppOpensAndTakesBackHoldsWhatItWrote(string $buffering): void
    {
        $before = count(Sink::raw());
        $fpm = $this->fpm($buffering);
        try {
            $response = $fpm->request(__DIR__ . '/../Apps/buffer.php');
            $turns = Sink::waitFor($before, 1);
        } finally {
            $fpm->stop();
        }

        $this->assertSame('[AB]', $response['body']);
        $this->assertSame('[AB]', $turns[0]['delivered']['text']);
    }

    /** The built-in server is where a flushed event waits behind a buffer of Cortad's own. */
    #[DataProvider('buffering')]
    public function testFlushingReachesThePersonAsSoonAsItDoesWithoutCortad(string $buffering): void
    {
        $before = count(Sink::raw());
        $env = ['PROVIDER_ORIGIN' => Sink::origin()];
        $with = new BuiltIn(__DIR__ . '/../Apps', $env + ['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin()], ['output_buffering' => $buffering]);
        $without = new BuiltIn(__DIR__ . '/../Apps', $env, ['output_buffering' => $buffering]);
        try {
            $watched = $with->get('/flush.php');
            $bare = $without->get('/flush.php');
            $turns = Sink::waitFor($before, 1);
        } finally {
            $with->stop();
            $without->stop();
        }

        $this->assertLessThan(0.35, $bare['firstByte'], 'the app itself does not stream');
        $this->assertLessThan(0.35, $watched['firstByte'], 'the first event waited for the second');
        $this->assertSame($bare['body'], $watched['body']);
        $this->assertSame("data: one\n\ndata: two\n\n", $turns[0]['delivered']['text']);
    }
}
