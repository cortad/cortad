<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

use Cortad\Cortad;
use Cortad\Runtime;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;
use PHPUnit\Framework\TestCase as PhpUnitTestCase;

abstract class TestCase extends PhpUnitTestCase
{
    protected function setUp(): void
    {
        Runtime::reset();
        putenv('CORTAD_API_KEY=' . Sink::KEY);
        putenv('CORTAD_URL=' . Sink::origin());
        putenv('CORTAD_DISABLED');
        Sink::answer(202);
    }

    protected function tearDown(): void
    {
        Runtime::reset();
        Sink::answer(202);
    }

    /** A Guzzle client with Cortad on its stack, over $handler or the real network. */
    protected function client(?callable $handler = null, array $options = []): Client
    {
        $stack = HandlerStack::create($handler);
        $stack->push(Cortad::guzzle());

        return new Client(['handler' => $stack] + $options);
    }

    /** One chat call to the stand-in's OpenAI, read to its end. */
    protected function chat(Client $client, string $question, bool $stream = false): string
    {
        $response = $client->post(Sink::origin() . '/openai/v1/chat/completions', [
            'json' => ['model' => 'gpt-test', 'stream' => $stream, 'messages' => [['role' => 'user', 'content' => $question]]],
            'stream' => $stream,
        ]);

        return (string) $response->getBody();
    }
}
