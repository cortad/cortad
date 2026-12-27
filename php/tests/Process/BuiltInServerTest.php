<?php

declare(strict_types=1);

namespace Cortad\Tests\Process;

use Cortad\Post;
use Cortad\Tests\Support\BuiltIn;
use Cortad\Tests\Support\Sink;
use Cortad\Tests\Support\SlowCortad;
use PHPUnit\Framework\TestCase;

/**
 * PHP's built-in server cannot finish a response before the script ends, so the send runs while the
 * person waits. What is promised there is a bound, which these hold to.
 */
final class BuiltInServerTest extends TestCase
{
    private const APP = '/model.php';

    public function testAHealthySendDelaysTheResponseByLittleAndTheTurnArrives(): void
    {
        $before = count(Sink::raw());
        $server = new BuiltIn(__DIR__ . '/../Apps', ['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => Sink::origin(), 'PROVIDER_ORIGIN' => Sink::origin()]);
        try {
            $response = $server->get(self::APP);
        } finally {
            $server->stop();
        }

        $this->assertSame('Your claim is open.', $response['body']);
        $this->assertLessThan(0.5, $response['seconds']);
        $this->assertCount(1, Sink::since($before));
    }

    public function testACortadThatDoesNotAnswerHoldsTheResponseNoLongerThanTheSendTimeout(): void
    {
        $cortad = new SlowCortad(10_000);
        $server = new BuiltIn(__DIR__ . '/../Apps', ['CORTAD_API_KEY' => Sink::KEY, 'CORTAD_USER_HEADER' => 'X-User-Id', 'CORTAD_URL' => $cortad->origin, 'PROVIDER_ORIGIN' => Sink::origin()]);
        try {
            $response = $server->get(self::APP);
        } finally {
            $server->stop();
            $cortad->stop();
        }

        $this->assertSame('Your claim is open.', $response['body']);
        $this->assertLessThan(Post::TIMEOUT + 0.5, $response['seconds']);
    }
}
