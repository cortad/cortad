<?php

declare(strict_types=1);

namespace Cortad\Tests\Sdk;

use Composer\InstalledVersions;
use Cortad\Tests\Support\Fpm;
use Cortad\Tests\Support\LaravelApp;
use Cortad\Tests\Support\ReadsTurns;
use Cortad\Tests\Support\SlowCortad;
use Cortad\Tests\Support\Sink;
use PHPUnit\Framework\Attributes\Group;
use PHPUnit\Framework\Attributes\TestDox;
use PHPUnit\Framework\TestCase;

#[Group('laravel')]
#[TestDox('Laravel, with nothing in the app but the package installed')]
final class LaravelTest extends TestCase
{
    use ReadsTurns;

    private static Fpm $fpm;

    public static function setUpBeforeClass(): void
    {
        Fpm::require();
        LaravelApp::install();
        self::$fpm = new Fpm(['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin(), 'PROVIDER_ORIGIN' => Sink::origin()], 4);
        self::$fpm->start();
    }

    public static function tearDownAfterClass(): void
    {
        self::$fpm->stop();
    }

    /** @return array{status: int, headers: string, body: string, seconds: float} */
    private function post(string $path): array
    {
        return self::$fpm->request(LaravelApp::ROOT . '/public/index.php', 'POST', ['X-User-Id' => 'person-1', 'Content-Type' => 'application/json'], '{"conversationId":"conv-laravel-1"}', $path);
    }

    /** @return list<array<string, mixed>> */
    private function turnsAfter(int $before): array
    {
        for ($deadline = microtime(true) + 5; count(Sink::read()) <= $before && microtime(true) < $deadline; usleep(20_000)) {
        }

        return Sink::readSince($before);
    }

    #[TestDox('The app has no Cortad line: no provider, no middleware, no key in its files')]
    public function testTheAppHoldsNoCortadLine(): void
    {
        $this->assertDoesNotMatchRegularExpression('/cortad\\\\laravel|cortad::|cortad\/cortad|ct_ing_/i', LaravelApp::source());
    }

    #[TestDox('The HTTP client, whole and streamed, inside a request, with person and conversation read from the request')]
    public function testHttpClient(): void
    {
        $before = count(Sink::read());
        $response = $this->post('/http');

        $this->assertSame([200, 'Your claim is open.'], [$response['status'], $response['body']]);
        $this->assertRead($this->turnsAfter($before), 'gpt-test', 'conv-laravel-1', 'person-1');
    }

    #[TestDox('Behind sign-in, the person is the user Laravel\'s guard resolved, not the header the request carried')]
    public function testTheSignedInUserIsThePerson(): void
    {
        $before = count(Sink::read());
        $response = $this->post('/mine');

        $this->assertSame([200, 'Your claim is open.'], [$response['status'], $response['body']]);
        $this->assertRead($turns = $this->turnsAfter($before), 'gpt-test', 'conv-laravel-1', '42');
        $this->assertSame('request', $turns[0]['user_source']);
    }

    #[TestDox('openai-php/laravel, whole and streamed, through its own binding')]
    public function testOpenAiPhpLaravel(): void
    {
        $version = (string) InstalledVersions::getVersion('openai-php/laravel');
        if (!version_compare($version, '0.22', '>=') || !version_compare($version, '0.23', '<')) {
            $this->markTestSkipped("openai-php/laravel {$version} is not the release the binding was written against");
        }
        $before = count(Sink::read());
        $response = $this->post('/openai');

        $this->assertSame([200, 'Your claim is open.'], [$response['status'], $response['body']]);
        $this->assertRead($this->turnsAfter($before), 'gpt-test', 'conv-laravel-1', 'person-1');
    }

    #[TestDox('The response is finished before the send begins, with an API that takes 1.5 seconds to answer')]
    public function testTheResponseIsFinishedBeforeTheSendBegins(): void
    {
        $api = new SlowCortad(1500);
        $fpm = new Fpm(['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => $api->origin, 'PROVIDER_ORIGIN' => Sink::origin()], 2);
        $fpm->start();
        try {
            $response = $fpm->request(LaravelApp::ROOT . '/public/index.php', 'POST', ['X-User-Id' => 'person-1'], '', '/http');
            for ($deadline = microtime(true) + 6; $api->arrivals() === [] && microtime(true) < $deadline; usleep(50_000)) {
            }
            $arrivals = count($api->arrivals());
        } finally {
            $fpm->stop();
            $api->stop();
        }

        $this->assertSame('Your claim is open.', $response['body']);
        $this->assertLessThan(0.75, $response['seconds'], 'the person waited for the send');
        $this->assertSame(1, $arrivals);
    }

    #[TestDox('A request that fails after a model call is a turn with the status the person got')]
    public function testARequestThatFailsKeepsItsStatus(): void
    {
        $before = count(Sink::raw());
        $response = $this->post('/broken');

        $this->assertSame(500, $response['status']);
        $turns = Sink::waitFor($before, 1);
        $this->assertSame([500, 1], [$turns[0]['status'], count($turns[0]['calls'])]);
    }

    #[TestDox('A request that calls no model sends nothing')]
    public function testARequestWithoutAModelCallSendsNothing(): void
    {
        $before = count(Sink::raw());
        $this->assertSame('ok', self::$fpm->request(LaravelApp::ROOT . '/public/index.php', 'GET', [], '', '/health')['body']);
        usleep(300_000);
        $this->assertCount($before, Sink::raw());
    }
}
