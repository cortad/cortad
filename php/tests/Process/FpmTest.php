<?php

declare(strict_types=1);

namespace Cortad\Tests\Process;

use Cortad\Tests\Support\Fpm;
use Cortad\Tests\Support\SlowCortad;
use Cortad\Tests\Support\Sink;
use PHPUnit\Framework\TestCase;

/** A plain PHP app under a real php-fpm: the response is finished before anything is sent. */
final class FpmTest extends TestCase
{
    private const DELAY_MS = 1500;

    private static Fpm $fpm;
    private static SlowCortad $cortad;

    public static function setUpBeforeClass(): void
    {
        Fpm::require();
        self::$cortad = new SlowCortad(self::DELAY_MS);
        self::$fpm = new Fpm([
            'CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id',
            'CORTAD_URL' => self::$cortad->origin,
            'PROVIDER_ORIGIN' => Sink::origin(),
        ]);
        self::$fpm->start();
    }

    public static function tearDownAfterClass(): void
    {
        self::$fpm->stop();
        self::$cortad->stop();
    }

    public function testTheResponseIsFinishedBeforeTheSendBegins(): void
    {
        $arrivals = count(self::$cortad->arrivals());
        $response = self::$fpm->request(__DIR__ . '/../Apps/model.php', 'POST', ['X-User-Id' => 'person-1', 'Content-Type' => 'application/json'], '{"conversationId":"conv-fpm-1"}');

        $this->assertSame([200, 'Your claim is open.'], [$response['status'], $response['body']]);
        $this->assertStringContainsString('text/plain', $response['headers']);
        $this->assertLessThan(self::DELAY_MS / 1000 / 2, $response['seconds'], 'the person waited for the send');

        for ($deadline = microtime(true) + 6; count(self::$cortad->arrivals()) <= $arrivals && microtime(true) < $deadline; usleep(50_000)) {
        }
        $this->assertCount($arrivals + 1, self::$cortad->arrivals(), 'the worker sent after the response');
    }

    public function testEveryRequestAtOnceIsItsOwnTurnWithItsOwnPerson(): void
    {
        $fpm = new Fpm(['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin(), 'PROVIDER_ORIGIN' => Sink::origin()]);
        $fpm->start();
        try {
            $before = count(Sink::raw());
            $requests = array_map(static fn (int $i) => ['script' => __DIR__ . '/../Apps/model.php', 'method' => 'POST', 'headers' => ['X-User-Id' => "person-{$i}", 'Content-Type' => 'application/json'], 'body' => '{"conversationId":"conv-many-' . $i . '"}'], range(1, 24));
            $responses = $fpm->concurrently($requests);
            $turns = Sink::waitFor($before, 24);
        } finally {
            $fpm->stop();
        }

        $this->assertSame(array_fill(0, 24, 'Your claim is open.'), array_column($responses, 'body'));
        $this->assertCount(24, array_unique(array_column($turns, 'id')));
        $this->assertCount(24, array_unique(array_column($turns, 'user')));
        foreach ($turns as $turn) {
            $this->assertCount(2, $turn['calls']);
            $this->assertSame('Your claim is open.', $turn['delivered']['text']);
        }
    }

    public function testACallMadeByAShutdownFunctionOfTheAppIsStillInTheTurn(): void
    {
        $before = count(Sink::raw());
        $fpm = new Fpm(['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin(), 'PROVIDER_ORIGIN' => Sink::origin()]);
        $fpm->start();
        try {
            $fpm->request(__DIR__ . '/../Apps/late.php');
            $turns = Sink::waitFor($before, 1);
        } finally {
            $fpm->stop();
        }
        $this->assertCount(1, $turns);
        $this->assertCount(2, $turns[0]['calls']);
    }

    public function testAnUncaughtExceptionIsTheTurnsErrorAndItsStatusIsThePersons(): void
    {
        $before = count(Sink::raw());
        $fpm = new Fpm(['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin(), 'PROVIDER_ORIGIN' => Sink::origin()]);
        $fpm->start();
        try {
            $response = $fpm->request(__DIR__ . '/../Apps/crash.php');
            $turns = Sink::waitFor($before, 1);
        } finally {
            $fpm->stop();
        }
        $this->assertSame(500, $response['status']);
        $this->assertSame(500, $turns[0]['status']);
        $this->assertSame('FatalError', $turns[0]['error']['name']);
        $this->assertStringContainsString('the app broke for [redacted:email]', $turns[0]['error']['message']);
    }

    /** Output buffering is pinned off: a php.ini that buffers holds the first words with or without Cortad, which OutputBufferTest covers. */
    public function testStreamingToThePersonIsAsImmediateAsBefore(): void
    {
        $before = count(Sink::raw());
        $fpm = new Fpm(['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin(), 'PROVIDER_ORIGIN' => Sink::origin()], 8, ['output_buffering' => '0']);
        $fpm->start();
        try {
            $response = $fpm->request(__DIR__ . '/../Apps/stream.php');
            $turns = Sink::waitFor($before, 1);
        } finally {
            $fpm->stop();
        }
        $this->assertSame('Your claim is open.', $response['body']);
        $this->assertLessThan(0.35, $response['firstByte'], 'the first words waited for the rest');
        $this->assertGreaterThan(0.6, $response['seconds']);
        $this->assertSame('Your claim is open.', $turns[0]['delivered']['text']);
        $this->assertStringStartsWith('text/plain', $turns[0]['delivered']['type']);
    }
}
