<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Tests\Support\Tunnel;
use PHPUnit\Framework\TestCase;

/** A delivery over real TLS, direct and through the HTTP proxy the environment names. */
final class PostTest extends TestCase
{
    private static Tunnel $tunnel;

    public static function setUpBeforeClass(): void
    {
        self::$tunnel = new Tunnel();
    }

    public static function tearDownAfterClass(): void
    {
        self::$tunnel->stop();
    }

    private static function proxy(string $credentials = ''): string
    {
        return "http://{$credentials}127.0.0.1:" . self::$tunnel->proxyPort;
    }

    public function testWithoutAProxyItGoesStraightToTheServer(): void
    {
        $seen = self::$tunnel->seen();

        $this->assertSame('202', self::$tunnel->post());
        $after = self::$tunnel->seen();
        $this->assertSame([$seen['posts'] + 1, $seen['connects']], [$after['posts'], $after['connects']]);
    }

    public function testHttpsProxyCarriesItThroughAConnectTunnelWithItsCredentials(): void
    {
        $seen = self::$tunnel->seen();

        $this->assertSame('202', self::$tunnel->post(['HTTPS_PROXY' => self::proxy('deming:p%40ss@')]));
        $after = self::$tunnel->seen();
        $this->assertSame($seen['posts'] + 1, $after['posts']);
        $this->assertSame([['target' => 'localhost:' . self::$tunnel->targetPort, 'auth' => 'Basic ' . base64_encode('deming:p@ss')]], array_slice($after['connects'], count($seen['connects'])));
    }

    public function testNoProxyNamesTheHostsThatGoStraightThere(): void
    {
        $seen = self::$tunnel->seen();

        $this->assertSame('202', self::$tunnel->post(['HTTPS_PROXY' => self::proxy(), 'NO_PROXY' => 'example.org, .localhost']));
        $this->assertSame($seen['connects'], self::$tunnel->seen()['connects']);
    }

    public function testAProxyThatIsNotThereMeansNothingWasSent(): void
    {
        $posts = self::$tunnel->seen()['posts'];

        $this->assertSame('none', self::$tunnel->post(['HTTPS_PROXY' => 'http://127.0.0.1:1']));
        $this->assertSame($posts, self::$tunnel->seen()['posts']);
    }
}
