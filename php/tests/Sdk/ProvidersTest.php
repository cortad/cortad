<?php

declare(strict_types=1);

namespace Cortad\Tests\Sdk;

use Cortad\Tests\Support\ReadsTurns;
use Cortad\Tests\Support\Served;
use Cortad\Tests\Support\Sink;
use Cortad\Tests\Support\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\TestDox;

#[TestDox('A Guzzle client with Cortad::guzzle(), against each provider API a PHP SDK speaks')]
final class ProvidersTest extends TestCase
{
    use ReadsTurns;

    /** @return iterable<string, array{string, string, string, array<string, mixed>, array<string, mixed>}> */
    public static function providers(): iterable
    {
        $ask = self::$asked;
        yield 'OpenAI Chat Completions' => ['/openai/v1/chat/completions', '/openai/v1/chat/completions', 'gpt-test', ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => $ask]]], ['stream' => true]];
        yield 'OpenAI Responses' => ['/openai/v1/responses', '/openai/v1/responses', 'gpt-test', ['model' => 'gpt-test', 'input' => $ask], ['stream' => true]];
        yield 'Anthropic Messages' => ['/anthropic/v1/messages', '/anthropic/v1/messages', 'claude-test', ['model' => 'claude-test', 'max_tokens' => 100, 'messages' => [['role' => 'user', 'content' => $ask]]], ['stream' => true]];
        yield 'Google Gemini generateContent' => ['/google/v1beta/models/gemini-test:generateContent', '/google/v1beta/models/gemini-test:streamGenerateContent?alt=sse', 'gemini-test', ['contents' => [['role' => 'user', 'parts' => [['text' => $ask]]]]], []];
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, mixed> $streamed
     */
    #[DataProvider('providers')]
    public function testWholeAndStreamed(string $whole, string $stream, string $model, array $body, array $streamed): void
    {
        $client = $this->client();
        $before = count(Sink::read());
        Served::request(function () use ($client, $whole, $stream, $body, $streamed): void {
            $client->post(Sink::origin() . $whole, ['json' => $body]);
            $reply = $client->post(Sink::origin() . $stream, ['json' => $body + $streamed, 'stream' => true]);
            while (!$reply->getBody()->eof()) {
                $reply->getBody()->read(64);
            }
            echo 'Your claim is open.';
        }, ['HTTP_X_USER_ID' => 'person-1', 'CONTENT_TYPE' => 'application/json'], '{"conversationId":"conv-guzzle-1"}');

        $this->assertRead(Sink::readSince($before), $model, 'conv-guzzle-1', 'person-1');
    }
}
