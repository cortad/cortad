<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Cortad;
use Cortad\Runtime;
use Cortad\Settings;
use Cortad\Tests\Support\Served;
use Cortad\Tests\Support\Sink;
use Cortad\Tests\Support\SlowCortad;
use Cortad\Tests\Support\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;

final class WireTest extends TestCase
{
    private string $log = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->log = tempnam(sys_get_temp_dir(), 'cortad-log');
        ini_set('error_log', $this->log);
    }

    protected function tearDown(): void
    {
        ini_restore('error_log');
        unlink($this->log);
        putenv('GITHUB_SHA');
        parent::tearDown();
    }

    private function said(): string
    {
        return (string) file_get_contents($this->log);
    }

    private function oneTurn(): void
    {
        Served::request(fn () => $this->chat($this->client(), 'hi'));
    }

    public function testADeliveryIsSignedGzippedAndNamesTheRuntimeAndTheRelease(): void
    {
        putenv('GITHUB_SHA=abc123');
        Runtime::reset();
        $before = count(Sink::batches());
        $this->oneTurn();

        $batch = Sink::batches()[$before];
        $this->assertTrue($batch['signed'], 'the stand-in checks the signature as the API does');
        $this->assertTrue($batch['gzip']);
        $this->assertSame(['cortad-php/' . Cortad::VERSION, 'abc123', 0], [$batch['body']['sdk'], $batch['body']['release'], $batch['body']['dropped']]);
        $this->assertSame('abc123', $batch['body']['raw'][0]['release']);
    }

    public function testTheApiReadsTheTurnAsItReadsAnyOther(): void
    {
        $before = count(Sink::read());
        Served::request(fn () => $this->chat($this->client(), 'Is my claim open?'), ['HTTP_X_USER_ID' => 'p-1']);
        $turn = Sink::readSince($before)[0];

        $this->assertSame(['Is my claim open?', 'gpt-test'], [$turn['input'], $turn['calls'][0]['model']]);
        $this->assertStringContainsString('Your claim', json_encode($turn['calls'][0]['output']));
    }

    public function testAKeyThatIsNotCortadsOrAnAddressThatIsNotCortadStaysOffAndSaysSoOnce(): void
    {
        foreach ([['sk-not-cortad-0123456789', Sink::origin(), 'is not a Cortad API key'], [Sink::KEY, 'https://example.com', 'is not Cortad']] as [$key, $url, $said]) {
            Runtime::reset();
            putenv("CORTAD_API_KEY={$key}");
            putenv("CORTAD_URL={$url}");
            $before = count(Sink::raw());
            $this->oneTurn();
            $this->oneTurn();
            $this->assertCount($before, Sink::raw());
            $this->assertSame(1, substr_count($this->said(), $said), $this->said());
        }
    }

    /** @return iterable<string, array{string, bool}> */
    public static function addresses(): iterable
    {
        yield 'cortad' => ['https://cortad.com', true];
        yield 'a subdomain' => ['https://eu.cortad.com/', true];
        yield 'localhost over http' => ['http://localhost:3000', true];
        yield 'loopback' => ['http://127.0.0.1:8787', true];
        yield 'ipv6 loopback' => ['http://[::1]:8787', true];
        yield 'cortad over http' => ['http://cortad.com', false];
        yield 'a lookalike' => ['https://cortad.com.evil.example', false];
        yield 'a suffix' => ['https://evilcortad.com', false];
        yield 'credentials in front' => ['https://cortad.com@evil.example', false];
        yield 'not a url' => ['cortad', false];
        yield 'a port out of range' => ['http://localhost:99999', false];
        yield 'a ftp address' => ['ftp://localhost', false];
    }

    #[DataProvider('addresses')]
    public function testOnlyCortadOrThisMachineIsAnAddress(string $raw, bool $allowed): void
    {
        $this->assertSame($allowed, Settings::api($raw) !== null, $raw);
    }

    public function testTheAddressIsRebuiltFromTheHostThatWasChecked(): void
    {
        $this->assertSame('https://cortad.com/api', Settings::api('https://evil.example\\@cortad.com'));
        $this->assertSame('https://cortad.com:8443/api', Settings::api('https://cortad.com:8443/x?y=1#z'));
    }

    public function testADisabledRuntimeKeepsNothing(): void
    {
        putenv('CORTAD_DISABLED=1');
        $before = count(Sink::raw());
        $this->oneTurn();
        $this->assertCount($before, Sink::raw());
        $this->assertSame('', $this->said());
    }

    public function testAKeySetAfterStartTurnsDemingOn(): void
    {
        putenv('CORTAD_API_KEY=');
        $before = count(Sink::raw());
        $this->oneTurn();
        putenv('CORTAD_API_KEY=' . Sink::KEY);
        $this->oneTurn();
        $this->assertCount($before, Sink::raw(), 'it looks again only after a second');

        usleep(1_050_000);
        $this->oneTurn();
        $this->assertCount($before + 1, Sink::raw());
    }

    public function testARefusedKeyTurnsDemingOffAndSaysSoOnce(): void
    {
        Sink::answer(401);
        $before = count(Sink::raw());
        $this->oneTurn();
        $this->assertCount($before + 1, Sink::raw());
        $this->oneTurn();
        $this->oneTurn();
        $this->assertCount($before + 1, Sink::raw(), 'nothing more is sent');
        $this->assertSame(1, substr_count($this->said(), 'the API key was refused'));
    }

    public function testADeliveryTheApiCannotTakeYetGoesAgainAfterItsBackoff(): void
    {
        Sink::answer(503);
        $before = count(Sink::raw());
        $this->oneTurn();
        $this->assertCount($before + 1, Sink::raw());

        Sink::answer(202);
        Cortad::flush();
        $this->assertCount($before + 1, Sink::raw(), 'it waits out the first second');

        usleep(1_050_000);
        Cortad::flush();
        $turns = Sink::since($before);
        $this->assertCount(2, $turns);
        $this->assertSame($turns[0]['id'], $turns[1]['id']);
        $this->assertSame(0, Sink::batches()[count(Sink::batches()) - 1]['body']['dropped']);
    }

    public function testAfterFiveAttemptsTheTurnIsDroppedAndCounted(): void
    {
        Sink::answer(500);
        $before = count(Sink::batches());
        $this->oneTurn();
        for ($attempt = 1; $attempt < 5; $attempt++) {
            $this->skipBackoff();
            Cortad::flush();
        }
        $this->assertCount($before + 5, Sink::batches());

        $this->skipBackoff();
        Cortad::flush();
        $this->assertCount($before + 5, Sink::batches(), 'the turn is gone');

        Sink::answer(202);
        $this->skipBackoff();
        $this->oneTurn();
        $last = Sink::batches()[count(Sink::batches()) - 1];
        $this->assertSame(1, $last['body']['dropped']);
        $this->assertCount(1, $last['body']['raw']);
    }

    public function testASlowApiCostsTheWorkerNoMoreThanTheTimeout(): void
    {
        $slow = new SlowCortad(10_000);
        putenv("CORTAD_URL={$slow->origin}");
        Runtime::reset();
        try {
            $start = microtime(true);
            $this->oneTurn();
            $took = microtime(true) - $start;
        } finally {
            $slow->stop();
        }
        $this->assertGreaterThan(1.9, $took);
        $this->assertLessThan(2.6, $took);
    }

    public function testADeliveryTheApiDoesNotWantIsDropped(): void
    {
        Sink::answer(400);
        $before = count(Sink::raw());
        $this->oneTurn();
        Sink::answer(202);
        usleep(50_000);
        Cortad::flush();
        $this->assertCount($before + 1, Sink::raw());
    }

    public function testManyTurnsGoInBatchesOfFifty(): void
    {
        $before = count(Sink::batches());
        $client = $this->client();
        for ($i = 0; $i < 120; $i++) {
            $this->chat($client, "q{$i}");
        }
        Cortad::flush();
        $batches = array_slice(Sink::batches(), $before);
        $this->assertSame([50, 50, 20], array_map(static fn (array $batch) => count($batch['body']['raw']), $batches));
    }

    private function skipBackoff(): void
    {
        $wire = Runtime::get()->wire();
        (new \ReflectionProperty($wire, 'notBefore'))->setValue($wire, 0.0);
    }
}
