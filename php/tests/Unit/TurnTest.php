<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Cortad;
use Cortad\Runtime;
use Cortad\Tests\Support\Served;
use Cortad\Tests\Support\Sink;
use Cortad\Tests\Support\Stub;
use Cortad\Tests\Support\TestCase;
use GuzzleHttp\Psr7\Response;

final class TurnTest extends TestCase
{
    private const REQUEST = [
        'REQUEST_METHOD' => 'POST',
        'REQUEST_URI' => '/api/ask',
        'CONTENT_TYPE' => 'application/json',
        'HTTP_X_USER_ID' => 'user-7',
        'HTTP_COOKIE' => 'cortad_visit=0f0e0d0c-aaaa',
    ];

    public function testAServedRequestIsOneTurnWithWhoAskedAndWhatTheyReceived(): void
    {
        $client = $this->client();
        $served = Served::request(function () use ($client): void {
            $client->get(Sink::origin() . '/__state');
            $this->chat($client, 'Is my claim open? Write to ana@example.com');
            echo 'Your claim ';
            flush();
            echo 'is ', 'open.';
        }, self::REQUEST, '{"conversationId":"conv-12345","message":"hi"}');

        $this->assertSame('Your claim is open.', $served['output']);
        $this->assertCount(1, $served['turns']);
        $turn = $served['turns'][0];
        $this->assertSame(Sink::digest('user', 'user-7'), $turn['user']);
        $this->assertSame('header', $turn['user_source']);
        $this->assertSame([Sink::digest('conversation', 'conv-12345'), 'request'], [$turn['conversation'], $turn['conversation_source']]);
        $this->assertSame(['0f0e0d0c-aaaa', 200], [$turn['visit'], $turn['status']]);
        $this->assertArrayNotHasKey('aborted', $turn);
        $this->assertArrayNotHasKey('error', $turn);
        $this->assertSame('Your claim is open.', $turn['delivered']['text']);
        $this->assertSame(ini_get('default_mimetype'), $turn['delivered']['type']);
        $this->assertSame([['kind' => 'http', 'method' => 'GET', 'host' => parse_url(Sink::origin(), PHP_URL_HOST) . ':' . parse_url(Sink::origin(), PHP_URL_PORT), 'path' => '/__state', 'status' => 200]], array_map(static fn (array $step) => array_diff_key($step, ['start' => 0, 'end' => 0]), $turn['steps']));

        $this->assertCount(1, $turn['calls']);
        $call = $turn['calls'][0];
        $this->assertSame(['/openai/v1/chat/completions', 200], [$call['path'], $call['status']]);
        $this->assertStringStartsWith('application/json', $call['type']);
        $this->assertGreaterThan(0, $call['start']);
        $this->assertGreaterThanOrEqual($call['start'], $call['end']);
        $this->assertStringContainsString('[redacted:email]', $call['sent']);
        $this->assertStringNotContainsString('ana@example.com', $call['sent']);
        $this->assertStringContainsString('"content":"Your claim is open."', $call['got']);
        $this->assertStringContainsString('"id":"c1"', $call['got']);
    }

    public function testNoModelCallMeansNoTurn(): void
    {
        $before = count(Sink::raw());
        $client = $this->client();
        $served = Served::request(static fn () => $client->get(Sink::origin() . '/__state'), self::REQUEST);
        $this->assertSame([], $served['turns']);
        $this->assertCount($before, Sink::raw());
    }

    public function testACallOnAModelsPathThatIsNoModelsIsAStepAndItsBodyStaysWithEveryPathMasked(): void
    {
        $client = $this->client();
        $notify = static fn () => $client->post(Sink::origin() . '/api/v10/channels/1234/messages', ['json' => ['content' => 'Your order shipped, Ana.'], 'http_errors' => false]);
        $this->assertSame([], Served::request($notify, self::REQUEST)['turns']);

        $served = Served::request(function () use ($client, $notify): void {
            $notify();
            $client->get(Sink::origin() . '/bot123456:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawq/getMe', ['http_errors' => false]);
            $this->chat($client, 'Is my claim open?');
        }, self::REQUEST);
        $turn = $served['turns'][0];
        $this->assertSame([['GET', '/bot123456:[redacted:token]/getMe'], ['POST', '/api/v10/channels/1234/messages']], array_map(static fn (array $step) => [$step['method'], $step['path']], $turn['steps']));
        $this->assertSame(['/openai/v1/chat/completions'], array_column($turn['calls'], 'path'));
        $this->assertStringNotContainsString('Ana', (string) json_encode($turn));
    }

    public function testACallOutsideAnyRequestIsATurnOfItsOwn(): void
    {
        $before = count(Sink::raw());
        $client = $this->client();
        $this->chat($client, 'Is my claim open?');
        $client->get(Sink::origin() . '/__state');
        Cortad::flush();

        $turns = Sink::since($before);
        $this->assertCount(1, $turns);
        $this->assertCount(1, $turns[0]['calls']);
        $this->assertArrayNotHasKey('steps', $turns[0]);
        $this->assertArrayNotHasKey('user', $turns[0]);
    }

    public function testIdentifyNamesThePersonAndLaysTheirTraits(): void
    {
        $client = $this->client();
        $before = count(Sink::read());
        $served = Served::request(function () use ($client): void {
            Cortad::identify('member-42', ['plan' => 'pro', 'email' => 'ana@example.com', 'seats' => 3, 'object' => new \stdClass()]);
            Cortad::conversation('case-7');
            $this->chat($client, 'I am ana@example.com');
        }, ['HTTP_X_USER_ID' => 'someone-else']);

        $turn = $served['turns'][0];
        $this->assertSame([Sink::digest('user', 'member-42'), 'app', Sink::digest('conversation', 'case-7'), 'app'], [$turn['user'], $turn['user_source'], $turn['conversation'], $turn['conversation_source']]);
        $this->assertSame(['plan' => 'pro', 'email' => 'ana@example.com', 'seats' => 3], $turn['traits']);
        $this->assertArrayNotHasKey('properties', $turn);
        $read = Sink::readSince($before)[0];
        $this->assertSame(['plan' => 'pro', 'email' => 'ana@example.com', 'seats' => 3], $read['traits'], "Cortad's reader keeps them as given");
        $this->assertSame('I am [redacted:email]', $read['input'], 'what was said stays masked');
    }

    public function testAnIdentityGivenBeforeAnyRequestIsOpenGoesToTheTurnThatFollows(): void
    {
        $before = count(Sink::raw());
        Cortad::identify('job-user');
        Cortad::conversation('job-1');
        $this->chat($this->client(), 'hi');
        Cortad::flush();

        $turn = Sink::since($before)[0];
        $this->assertSame([Sink::digest('user', 'job-user'), 'app', Sink::digest('conversation', 'job-1')], [$turn['user'], $turn['user_source'], $turn['conversation']]);
    }

    public function testASetOfPeopleKeepsTheirOwnTraits(): void
    {
        $client = $this->client();
        foreach (['a' => 'free', 'b' => 'pro'] as $user => $plan) {
            Cortad::identify($user, ['plan' => $plan]);
            Served::request(fn () => $this->chat($client, 'hi'), ['HTTP_X_USER_ID' => $user]);
        }
        $before = count(Sink::raw());
        $turn = Served::request(fn () => $this->chat($client, 'hi'), ['HTTP_X_USER_ID' => 'a'])['turns'][0];
        $this->assertSame(['plan' => 'free'], $turn['traits']);
        $this->assertCount($before + 1, Sink::raw());
    }

    public function testPastTenThousandTurnsWaitingTheOldestIsDroppedAndCounted(): void
    {
        $client = $this->client(Stub::responding(new Response(200, ['Content-Type' => 'application/json'], '{}')));
        for ($i = 0; $i <= 10_000; $i++) {
            $client->post('https://api.openai.com/v1/chat/completions', ['body' => '{}']);
        }

        $runtime = Runtime::get();
        $this->assertCount(10_000, (new \ReflectionProperty($runtime, 'ready'))->getValue($runtime));
        $this->assertSame(1, (new \ReflectionProperty($runtime->wire(), 'dropped'))->getValue($runtime->wire()));
    }

    public function testManyRequestsInOneProcessAreEachTheirOwnTurn(): void
    {
        $client = $this->client();
        $before = count(Sink::raw());
        for ($i = 0; $i < 50; $i++) {
            Served::request(fn () => $this->chat($client, "question {$i}"), ['HTTP_X_USER_ID' => "u{$i}"]);
        }
        $turns = Sink::since($before);
        $this->assertCount(50, $turns);
        $this->assertCount(50, array_unique(array_column($turns, 'id')));
        $this->assertCount(50, array_unique(array_column($turns, 'user')));
        foreach ($turns as $turn) {
            $this->assertCount(1, $turn['calls']);
        }
    }

    public function testCallsMadeAtOnceAreAllInTheTurn(): void
    {
        $client = $this->client();
        $served = Served::request(function () use ($client): void {
            $url = Sink::origin() . '/openai/v1/chat/completions';
            $promises = [];
            for ($i = 0; $i < 20; $i++) {
                $promises[] = $client->postAsync($url, ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => "q{$i}"]]]]);
            }
            \GuzzleHttp\Promise\Utils::unwrap($promises);
        });
        $this->assertCount(20, $served['turns'][0]['calls']);
    }

    public function testAnotherRequestWhileATurnIsOpenIsNotANestedTurn(): void
    {
        $client = $this->client();
        $served = Served::request(function () use ($client): void {
            Runtime::get()->open(static fn () => throw new \LogicException('a second turn was opened'));
            $this->chat($client, 'hi');
        });
        $this->assertCount(1, $served['turns']);
    }

    public function testAFatalErrorIsTheTurnsError(): void
    {
        $client = $this->client();
        $before = count(Sink::raw());
        Runtime::get()->open(static fn () => \Cortad\Inbound::fromServer([]));
        $this->chat($client, 'hi');
        Runtime::get()->settle(500, ['name' => 'FatalError', 'message' => 'Uncaught Error for ana@example.com']);
        Runtime::get()->send();

        $turn = Sink::since($before)[0];
        $this->assertSame(500, $turn['status']);
        $this->assertSame(['name' => 'FatalError', 'message' => 'Uncaught Error for [redacted:email]'], $turn['error']);
    }
}
