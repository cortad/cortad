<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Cortad;
use Cortad\Tests\Support\Served;
use Cortad\Tests\Support\Sink;
use Cortad\Tests\Support\Stub;
use Cortad\Tests\Support\TestCase;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\Exception\ServerException;
use GuzzleHttp\HandlerStack;
use GuzzleHttp\Psr7\NoSeekStream;
use GuzzleHttp\Psr7\PumpStream;
use GuzzleHttp\Psr7\Request;
use GuzzleHttp\Psr7\Response;
use GuzzleHttp\Psr7\StreamDecoratorTrait;
use GuzzleHttp\Psr7\Utils;
use Psr\Http\Message\StreamInterface;

final class WatchTest extends TestCase
{
    private const MODEL = 'https://api.openai.com/v1/chat/completions';
    private const QUESTION = '{"model":"m","messages":[{"role":"user","content":"caf' . "\u{e9}" . ' ☃"}]}';
    private const SSE = "data: {\"choices\":[{\"delta\":{\"content\":\"Your claim \"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"is open.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";

    /** @return array<string, mixed> the one turn the callable's model calls made */
    private function turnOf(callable $app): array
    {
        return Served::request(\Closure::fromCallable($app))['turns'][0];
    }

    public function testTheBytesTheProviderReceivesAndTheAppReadsAreTheAppsOwn(): void
    {
        $gzip = gzencode('{"choices":[{"message":{"content":"Your claim is open."}}]}');
        foreach (['plain' => [self::SSE, []], 'gzip' => [$gzip, ['Content-Encoding' => 'gzip']]] as $name => [$answer, $headers]) {
            $stub = Stub::responding(new Response(200, ['Content-Type' => 'application/json'] + $headers, $answer));
            $client = $this->client($stub, ['decode_content' => false]);
            $request = new Request('POST', self::MODEL, ['Content-Type' => 'application/json'], self::QUESTION);
            $served = Served::request(function () use ($client, $request, &$read): void {
                $read = (string) $client->send($request)->getBody();
            });

            $this->assertSame($answer, $read, "the app read other bytes ({$name})");
            $this->assertSame(self::QUESTION, $stub->received[0]['body'], "the provider received other bytes ({$name})");
            $this->assertSame(0, $stub->received[0]['position'], "the request body was left elsewhere ({$name})");
            $this->assertSame(self::QUESTION, $served['turns'][0]['calls'][0]['sent']);
        }
    }

    public function testARequestBodyThatCannotBeReadTwiceIsKeptAsTheHandlerReadsIt(): void
    {
        $chunks = [substr(self::QUESTION, 0, 20), substr(self::QUESTION, 20)];
        $stub = Stub::responding(new Response(200, ['Content-Type' => 'application/json'], '{"choices":[]}'));
        $client = $this->client($stub);
        $body = new PumpStream(static function () use (&$chunks) {
            return array_shift($chunks) ?? false;
        });
        $request = new Request('POST', self::MODEL, ['Content-Type' => 'application/json'], $body);

        $turn = $this->turnOf(fn () => $client->send($request));

        $this->assertSame(self::QUESTION, $stub->received[0]['body'], 'the provider received other bytes');
        $this->assertSame(self::QUESTION, $turn['calls'][0]['sent']);
    }

    public function testACompressedAnswerIsDecodedBeforeItIsSent(): void
    {
        $answer = '{"choices":[{"message":{"content":"Your claim is open."}}]}';
        foreach (['gzip' => gzencode($answer), 'deflate' => gzcompress($answer), 'raw deflate' => gzdeflate($answer)] as $encoding => $bytes) {
            $client = $this->client(Stub::responding(new Response(200, ['Content-Type' => 'application/json', 'Content-Encoding' => $encoding === 'raw deflate' ? 'deflate' : $encoding], $bytes)), ['decode_content' => false]);
            $turn = $this->turnOf(fn () => $client->post(self::MODEL, ['body' => self::QUESTION]));
            $this->assertSame($answer, $turn['calls'][0]['got'], $encoding);
        }
        $client = $this->client(Stub::responding(new Response(200, ['Content-Encoding' => 'br'], 'brotli bytes')), ['decode_content' => false]);
        $this->assertSame('', $this->turnOf(fn () => $client->post(self::MODEL, ['body' => self::QUESTION]))['calls'][0]['got']);
    }

    public function testAStreamIsReadBackExactlyAndKeepsWhatItOffers(): void
    {
        $source = new NoSeekStream(Utils::streamFor(self::SSE));
        $size = $source->getSize();
        $client = $this->client(Stub::responding(new Response(200, ['Content-Type' => 'text/event-stream'], $source)));
        $served = Served::request(function () use ($client, &$got, &$seen): void {
            $reply = $client->post(self::MODEL, ['body' => self::QUESTION, 'stream' => true]);
            $body = $reply->getBody();
            $seen = [get_class($reply), $body->isSeekable(), $body->isReadable(), $body->getSize()];
            $got = '';
            while (!$body->eof()) {
                $got .= $body->read(7);
            }
            $body->close();
        });

        $this->assertSame(self::SSE, $got);
        $this->assertSame([Response::class, false, true, $size], $seen);
        $call = $served['turns'][0]['calls'][0];
        $this->assertSame(self::SSE, $call['got']);
        $this->assertArrayNotHasKey('error', $call);
        $this->assertGreaterThan(0, $call['first']);
    }

    public function testAStreamClosedEarlyIsCutAndOneClosedAtItsEndIsNot(): void
    {
        $outcomes = [];
        foreach (['cut' => 40, 'whole' => 10_000, 'closed at its last event' => strlen(self::SSE)] as $name => $read) {
            $client = $this->client(Stub::responding(new Response(200, ['Content-Type' => 'text/event-stream'], new NoSeekStream(Utils::streamFor(self::SSE)))));
            $call = $this->turnOf(function () use ($client, $read): void {
                $body = $client->post(self::MODEL, ['body' => self::QUESTION, 'stream' => true])->getBody();
                $body->read($read);
                $body->close();
            })['calls'][0];
            $outcomes[$name] = $call['error']['name'] ?? null;
        }
        $this->assertSame(['cut' => 'AbortError', 'whole' => null, 'closed at its last event' => null], $outcomes);
    }

    public function testAStreamTheAppNeverFinishedIsCutWhenTheTurnEnds(): void
    {
        $client = $this->client(Stub::responding(new Response(200, ['Content-Type' => 'text/event-stream'], new NoSeekStream(Utils::streamFor(self::SSE)))));
        $call = $this->turnOf(function () use ($client): void {
            $client->post(self::MODEL, ['body' => self::QUESTION, 'stream' => true])->getBody()->read(40);
        })['calls'][0];
        $this->assertSame('AbortError', $call['error']['name']);
        $this->assertGreaterThan(0, $call['end']);
    }

    public function testTheAppsOwnExceptionsAreThrownAsTheyWere(): void
    {
        $refused = new ConnectException('cURL error 7: Failed to connect to api.openai.com?key=hunter2', new Request('POST', self::MODEL));
        $client = $this->client(new Stub(static fn () => $refused));
        $thrown = null;
        $turn = $this->turnOf(function () use ($client, &$thrown): void {
            try {
                $client->post(self::MODEL, ['body' => self::QUESTION]);
            } catch (\Throwable $e) {
                $thrown = $e;
            }
        });

        $this->assertSame($refused, $thrown);
        $call = $turn['calls'][0];
        $this->assertSame(0, $call['status']);
        $this->assertSame('Error', $call['error']['name']);
        $this->assertStringNotContainsString('hunter2', json_encode($turn));
    }

    public function testAnErrorStatusIsTheCallsStatusAndTheAppStillGetsItsException(): void
    {
        $client = $this->client(null);
        $thrown = null;
        $turn = $this->turnOf(function () use ($client, &$thrown): void {
            try {
                $client->post(Sink::origin() . '/openai/v1/chat/completions', ['json' => ['model' => 'boom', 'messages' => []]]);
            } catch (\Throwable $e) {
                $thrown = $e;
            }
        });

        $this->assertInstanceOf(ServerException::class, $thrown);
        $this->assertSame(500, $turn['calls'][0]['status']);
        $this->assertStringContainsString('"message":"boom"', $turn['calls'][0]['got']);
        $this->assertArrayNotHasKey('error', $turn['calls'][0]);
    }

    public function testNoQueryStringIsEverKept(): void
    {
        $stub = new Stub(static fn () => new Response(200, ['Content-Type' => 'application/json'], '{}'));
        $client = $this->client($stub);
        $turn = $this->turnOf(function () use ($client): void {
            $client->get('https://search.local/q?token=secret-token-1');
            $client->post(self::MODEL . '?api-key=secret-token-2', ['body' => self::QUESTION]);
        });

        $this->assertSame('/q', $turn['steps'][0]['path']);
        $this->assertSame('/v1/chat/completions', $turn['calls'][0]['path']);
        $this->assertStringNotContainsString('secret-token', json_encode($turn));
    }

    public function testTheHeadersTheAppSendsAreNeverKept(): void
    {
        $client = $this->client(new Stub(static fn () => new Response(200, ['Content-Type' => 'application/json', 'Set-Cookie' => 'sid=secret-cookie-1'], '{}')));
        $turn = $this->turnOf(fn () => $client->post(self::MODEL, ['body' => self::QUESTION, 'headers' => ['Authorization' => 'Bearer secret-key-12345', 'X-Api-Key' => 'secret-key-2']]));
        $this->assertStringNotContainsString('secret-', json_encode($turn));
    }

    public function testTwoCortadMiddlewaresOnOneStackWatchOnce(): void
    {
        $stack = HandlerStack::create(Stub::responding(new Response(200, [], '{}')));
        $stack->push(Cortad::guzzle());
        $stack->push(Cortad::guzzle());
        $client = new \GuzzleHttp\Client(['handler' => $stack]);
        $this->assertCount(1, $this->turnOf(fn () => $client->post(self::MODEL, ['body' => self::QUESTION]))['calls']);
    }

    public function testAFaultInsideCortadStopsThatPartWatchingAndLeavesTheAppAlone(): void
    {
        $log = tempnam(sys_get_temp_dir(), 'cortad-log');
        ini_set('error_log', $log);
        $stub = Stub::responding(new Response(200, [], 'answer'));
        $client = $this->client($stub);
        $broken = new class(Utils::streamFor(self::QUESTION)) implements StreamInterface {
            use StreamDecoratorTrait;

            private StreamInterface $stream;
            private int $asked = 0;

            public function __construct(StreamInterface $stream)
            {
                $this->stream = $stream;
            }

            public function isSeekable(): bool
            {
                if (++$this->asked === 2) {
                    throw new \RuntimeException('a fault in the watch, after Guzzle itself had asked');
                }

                return $this->stream->isSeekable();
            }
        };
        try {
            $served = Served::request(function () use ($client, $broken, &$answers): void {
                $answers[] = (string) $client->post(self::MODEL, ['body' => $broken])->getBody();
                $answers[] = (string) $client->post(self::MODEL, ['body' => self::QUESTION])->getBody();
            });
            $this->assertSame(['answer', 'answer'], $answers);
            $this->assertSame([], $served['turns']);
            $this->assertSame(1, substr_count((string) file_get_contents($log), "could not watch this app's outbound requests"));
        } finally {
            ini_restore('error_log');
            unlink($log);
        }
    }

    public function testWithoutAKeyNothingIsKept(): void
    {
        putenv('CORTAD_API_KEY=');
        $client = $this->client(Stub::responding(new Response(200, [], 'answer')));
        $served = Served::request(fn () => $client->post(self::MODEL, ['body' => self::QUESTION]));
        $this->assertSame([], $served['turns']);
        $this->assertSame(0, \Cortad\Buffer::held());
    }

    public function testABodyPastTheLimitIsKeptOnlyToItAndTheAppStillHasAllOfIt(): void
    {
        $big = str_repeat('word ', 1_100_000);
        $stub = Stub::responding(new Response(200, ['Content-Type' => 'text/plain'], $big));
        $client = $this->client($stub);
        $turn = $this->turnOf(function () use ($client, &$read): void {
            $read = (string) $client->post(self::MODEL, ['body' => self::QUESTION])->getBody();
        });
        $this->assertSame($big, $read);
        $this->assertSame(4 << 20, strlen($turn['calls'][0]['got']));

        // A request cut at the limit is no longer JSON a model reads: it goes as a step, its body never leaving.
        $served = Served::request(static fn () => $client->post(self::MODEL, ['body' => $big]));
        $this->assertSame($big, $stub->received[1]['body']);
        $this->assertSame([], $served['turns']);
        $this->assertSame(0, \Cortad\Buffer::held());
    }

    public function testACallPastTheSixtyFourthLeavesTheRequestsTurnForOneOfItsOwn(): void
    {
        $client = $this->client(Stub::responding(new Response(200, ['Content-Type' => 'application/json'], '{}')));
        $served = Served::request(function () use ($client): void {
            for ($i = 0; $i < 66; $i++) {
                $client->post(self::MODEL, ['body' => self::QUESTION]);
                $client->get('https://search.local/q');
            }
        }, ['HTTP_X_USER_ID' => 'u']);

        $calls = array_map(static fn (array $turn) => count($turn['calls']), $served['turns']);
        sort($calls);
        $this->assertSame([1, 1, 64], $calls);
        $requestTurn = array_values(array_filter($served['turns'], static fn (array $turn) => count($turn['calls']) === 64))[0];
        $this->assertCount(63, $requestTurn['steps'], 'a full turn takes no more');
    }

    public function testAnAnswerPastTheLimitIsKeptOnlyToIt(): void
    {
        $client = $this->client(Stub::responding(new Response(200, [], '{}')));
        $served = Served::request(function () use ($client): void {
            $client->post(self::MODEL, ['body' => self::QUESTION]);
            echo substr(str_repeat('word ', 50_000), 0, 200 << 10);
        });
        $this->assertSame(128 << 10, strlen($served['turns'][0]['delivered']['text']));
        $this->assertSame(200 << 10, strlen($served['output']));
    }
}
