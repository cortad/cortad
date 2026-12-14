<?php

declare(strict_types=1);

namespace Cortad\Tests\Sdk;

use Cortad\Tests\Support\Fpm;
use Cortad\Tests\Support\ReadsTurns;
use Cortad\Tests\Support\Sink;
use PHPUnit\Framework\Attributes\TestDox;
use PHPUnit\Framework\TestCase;

#[TestDox('openai-php/client in plain PHP under php-fpm')]
final class OpenAiPhpTest extends TestCase
{
    use ReadsTurns;

    #[TestDox('Whole and streamed chat calls through a Guzzle client with Cortad::guzzle(), after Cortad::start()')]
    public function testChatWholeAndStreamed(): void
    {
        if (!class_exists(\OpenAI::class)) {
            $this->markTestSkipped('openai-php/client is not installed: no release of it for PHP 8.1 is free of security advisories.');
        }
        Fpm::require();
        $fpm = new Fpm(['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin(), 'PROVIDER_ORIGIN' => Sink::origin()]);
        $fpm->start();
        try {
            $before = count(Sink::read());
            $response = $fpm->request(__DIR__ . '/../Apps/openai.php', 'POST', ['X-User-Id' => 'person-1', 'Content-Type' => 'application/json'], '{"conversationId":"conv-php-1"}');
            for ($deadline = microtime(true) + 5; count(Sink::read()) <= $before && microtime(true) < $deadline; usleep(20_000)) {
            }
        } finally {
            $fpm->stop();
        }

        $this->assertSame('Your claim is open.', $response['body']);
        $this->assertRead(Sink::readSince($before), 'gpt-test', 'conv-php-1', 'person-1');
    }
}
