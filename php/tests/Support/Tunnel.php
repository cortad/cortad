<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

use PHPUnit\Framework\Assert;

/** An https server with a certificate of its own and an HTTP proxy in front of it, to send through. */
final class Tunnel
{
    /** @var resource */
    private $process;
    private string $dir;
    public readonly int $targetPort;
    public readonly int $proxyPort;

    public function __construct()
    {
        $this->dir = sys_get_temp_dir() . '/cortad-tls-' . bin2hex(random_bytes(4));
        mkdir($this->dir, 0700);
        $certify = proc_open(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', "{$this->dir}/key.pem", '-out', "{$this->dir}/cert.pem"], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
        Assert::assertSame(0, proc_close($certify), 'openssl could not make a certificate');

        $this->process = proc_open(['node', __DIR__ . '/tunnel.mjs'], [1 => ['pipe', 'w'], 2 => STDERR], $pipes, null, ['KEY' => "{$this->dir}/key.pem", 'CERT' => "{$this->dir}/cert.pem", 'PATH' => (string) getenv('PATH')]);
        $ports = json_decode((string) fgets($pipes[1]), true, 512, JSON_THROW_ON_ERROR);
        [$this->targetPort, $this->proxyPort] = [$ports['target'], $ports['proxy']];
    }

    /**
     * Posts to the server as the sender does, in a PHP that trusts its certificate.
     *
     * @param array<string, string> $env
     *
     * @return string the status, or "none"
     */
    public function post(array $env = []): string
    {
        $process = proc_open([PHP_BINARY, '-d', "openssl.cafile={$this->dir}/cert.pem", __DIR__ . '/post.php', "https://localhost:{$this->targetPort}/api/v1/turns"], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, null, $env + ['PATH' => (string) getenv('PATH')]);
        $status = stream_get_contents($pipes[1]);
        stream_get_contents($pipes[2]);
        proc_close($process);

        return (string) $status;
    }

    /** @return array{connects: list<array{target: string, auth: string}>, posts: int} */
    public function seen(): array
    {
        return json_decode((string) file_get_contents("http://127.0.0.1:{$this->proxyPort}/__seen"), true, 512, JSON_THROW_ON_ERROR);
    }

    public function stop(): void
    {
        proc_terminate($this->process);
        proc_close($this->process);
        array_map('unlink', glob("{$this->dir}/*") ?: []);
        @rmdir($this->dir);
    }
}
