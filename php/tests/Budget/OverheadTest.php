<?php

declare(strict_types=1);

namespace Cortad\Tests\Budget;

use Cortad\Cortad;
use Cortad\RawTurn;
use Cortad\Runtime;
use Cortad\Buffer;
use Cortad\Tests\Support\Sink;
use GuzzleHttp\Promise\FulfilledPromise;
use GuzzleHttp\Psr7\Request;
use GuzzleHttp\Psr7\Response;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Holds what Cortad adds to the app's path to its budget, measured against the same work done bare.
 * The budgets are set on the reference machine; a slower machine, such as a CI runner, scales them by how much
 * slower it does the same bare call, as the other runtimes do. Run with `composer bench`.
 */
final class OverheadTest extends TestCase
{
    private const REFERENCE_BARE_NS = 1_230;
    private static ?float $scale = null;
    private const MODEL = 'https://api.openai.com/v1/chat/completions';
    private const ANSWER = '{"id":"c1","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}]}';
    private const QUESTION = '{"model":"gpt-test","messages":[{"role":"system","content":"You answer claims."},{"role":"user","content":"Is my claim open?"}]}';

    /** @var array<string, string> */
    private array $server;

    protected function setUp(): void
    {
        Runtime::reset();
        putenv('CORTAD_API_KEY=' . Sink::KEY);
        putenv('CORTAD_URL=http://127.0.0.1:9');
        $this->server = $_SERVER;
        $_SERVER = ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/ask', 'HTTP_X_USER_ID' => 'u-1'] + $_SERVER;
        $this->assertNotNull(Runtime::get()->wire(), 'Cortad is off');
    }

    protected function tearDown(): void
    {
        $_SERVER = $this->server;
        Runtime::reset();
    }

    /** Finished turns wait for the send; a measurement never sends them. */
    private function discard(): void
    {
        $ready = new \ReflectionProperty(Runtime::get(), 'ready');
        $ready->setValue(Runtime::get(), []);
        Buffer::reset();
    }

    /** @return \Closure(Request, array): FulfilledPromise */
    private static function canned(string $body): \Closure
    {
        return static fn ($request, array $options) => new FulfilledPromise(new Response(200, ['Content-Type' => 'application/json'], $body));
    }

    /** @return iterable<string, array{string, float}> */
    public static function paths(): iterable
    {
        yield 'incoming request without a model call' => ['request', 1_500];
        yield 'outbound request outside a turn' => ['outside', 1_000];
        yield 'outbound request kept as a step' => ['step', 5_000];
        yield 'model call on the app\'s path' => ['model', 25_000];
        yield 'write to the person, in a turn that called a model' => ['write', 1_500];
    }

    #[DataProvider('paths')]
    public function testAddedStaysWithinBudget(string $path, float $budgetNs): void
    {
        [$with, $bare, $times] = match ($path) {
            'request' => $this->request(),
            'outside' => $this->outside(),
            'step' => $this->step(),
            'model' => $this->model(),
            'write' => $this->write(),
        };
        [$withNs, $bareNs] = Bench::pair($with, $bare, $times);
        $added = $withNs - $bareNs;
        $budget = $budgetNs * self::scale();
        fwrite(STDERR, sprintf("\n%-42s %7.0f ns added (%.0f with, %.0f bare)", $path, $added, $withNs, $bareNs));
        $this->assertLessThan($budget, $added, "{$path} adds {$added} ns, over its {$budget} ns budget");
    }

    private static function scale(): float
    {
        if (self::$scale === null) {
            $bare = self::canned('{}');
            $request = new Request('GET', 'https://search.local/q');
            $ns = Bench::nanos(static function (int $times) use ($bare, $request): void {
                for ($i = 0; $i < $times; $i++) {
                    $bare($request, [])->wait();
                }
            }, 20_000);
            self::$scale = max(1.0, $ns / self::REFERENCE_BARE_NS);
            fwrite(STDERR, sprintf("\nBudgets scaled by %.2f on this machine.", self::$scale));
        }

        return self::$scale;
    }

    /** @return array{\Closure, \Closure, int} */
    private function request(): array
    {
        $with = function (int $times): void {
            for ($i = 0; $i < $times; $i++) {
                Cortad::start();
                Runtime::get()->finish(200);
            }
        };

        return [$with, static function (int $times): void {
            for ($i = 0; $i < $times; $i++) {
                $served = static fn () => null;
                $served();
            }
        }, 20_000];
    }

    /** @return array{\Closure, \Closure, int} */
    private function outside(): array
    {
        $request = new Request('GET', 'https://search.local/q');
        $watched = Cortad::guzzle()(self::canned('{}'));
        $bare = self::canned('{}');

        return [
            static function (int $times) use ($watched, $request): void {
                for ($i = 0; $i < $times; $i++) {
                    $watched($request, [])->wait();
                }
            },
            static function (int $times) use ($bare, $request): void {
                for ($i = 0; $i < $times; $i++) {
                    $bare($request, [])->wait();
                }
            },
            20_000,
        ];
    }

    /** @return array{\Closure, \Closure, int} */
    private function step(): array
    {
        $request = new Request('GET', 'https://search.local/q');
        $watched = Cortad::guzzle()(self::canned('{}'));
        $bare = self::canned('{}');
        $perTurn = 150;

        return [
            function (int $times) use ($watched, $request, $perTurn): void {
                for ($i = 0; $i < $times; $i++) {
                    $i % $perTurn === 0 && Cortad::start();
                    $watched($request, [])->wait();
                    if ($i % $perTurn === $perTurn - 1) {
                        Runtime::get()->finish(200);
                    }
                }
                Runtime::get()->finish(200);
            },
            static function (int $times) use ($bare, $request): void {
                for ($i = 0; $i < $times; $i++) {
                    $bare($request, [])->wait();
                }
            },
            15_000,
        ];
    }

    /** @return array{\Closure, \Closure, int} */
    private function model(): array
    {
        $request = static fn () => new Request('POST', self::MODEL, ['Content-Type' => 'application/json'], self::QUESTION);
        $watched = Cortad::guzzle()(self::canned(self::ANSWER));
        $bare = self::canned(self::ANSWER);

        return [
            function (int $times) use ($watched, $request): void {
                for ($i = 0; $i < $times; $i++) {
                    Cortad::start();
                    $watched($request(), [])->wait();
                    Runtime::get()->finish(200);
                    if ($i % 40 === 39) {
                        $this->discard();
                    }
                }
                $this->discard();
            },
            static function (int $times) use ($bare, $request): void {
                for ($i = 0; $i < $times; $i++) {
                    $bare($request(), [])->wait();
                }
            },
            4_000,
        ];
    }

    /** @return array{\Closure, \Closure, int} */
    private function write(): array
    {
        $watched = Cortad::guzzle()(self::canned(self::ANSWER));
        $writes = static function (int $times): void {
            for ($i = 0; $i < $times; $i++) {
                echo 'x';
            }
        };

        return [
            function (int $times) use ($watched, $writes): void {
                ob_start();
                Cortad::start();
                $watched(new Request('POST', self::MODEL, ['Content-Type' => 'application/json'], self::QUESTION), [])->wait();
                $writes($times);
                Runtime::get()->finish(200);
                ob_end_clean();
                $this->discard();
            },
            static function (int $times) use ($writes): void {
                ob_start();
                $writes($times);
                ob_end_clean();
            },
            100_000,
        ];
    }

    public function testEncodingATurnForTheSendCostsLessThanAMillisecond(): void
    {
        $watched = Cortad::guzzle()(self::canned(self::ANSWER));
        $served = static function (bool $encode) use ($watched): \Closure {
            return static function (int $times) use ($watched, $encode): void {
                $ready = new \ReflectionProperty(Runtime::get(), 'ready');
                for ($i = 0; $i < $times; $i++) {
                    Cortad::start();
                    $watched(new Request('POST', self::MODEL, ['Content-Type' => 'application/json'], self::QUESTION), [])->wait();
                    Runtime::get()->finish(200);
                    foreach ($ready->getValue(Runtime::get()) as $turn) {
                        $encode && RawTurn::encode($turn, '', Sink::KEY);
                    }
                    $ready->setValue(Runtime::get(), []);
                    Buffer::reset();
                }
            };
        };
        [$with, $without] = Bench::pair($served(true), $served(false), 1_000);
        fwrite(STDERR, sprintf("\n%-42s %7.0f ns per turn, after the response", 'mask and encode a turn for the send', $with - $without));
        $this->assertLessThan(1_000_000, $with - $without);
    }
}
