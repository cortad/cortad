<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

use PHPUnit\Framework\Assert;

/** A real php-fpm with its own pool, spoken to over FastCGI as a web server speaks to it. */
final class Fpm
{
    private const FCGI_BEGIN = 1;
    private const FCGI_END = 3;
    private const FCGI_PARAMS = 4;
    private const FCGI_STDIN = 5;
    private const FCGI_STDOUT = 6;

    /** @var resource|null */
    private $process;
    private string $dir;
    private string $socket;

    /**
     * @param array<string, string> $env what the pool hands every request
     * @param array<string, string> $ini settings the pool fixes, as php.ini would
     */
    public function __construct(private readonly array $env, private readonly int $workers = 8, private readonly array $ini = [])
    {
    }

    /** Skips where there is no php-fpm, and fails on CI, where silently skipping would hide it. */
    public static function require(): void
    {
        if (is_executable(self::binary())) {
            return;
        }
        getenv('CI') ? Assert::fail('php-fpm is not installed') : Assert::markTestSkipped('php-fpm is not installed');
    }

    public function start(): void
    {
        $this->dir = sys_get_temp_dir() . '/cortad-fpm-' . bin2hex(random_bytes(4));
        mkdir($this->dir);
        $this->socket = "{$this->dir}/fpm.sock";
        $pool = ["[global]", "error_log = {$this->dir}/fpm.log", 'daemonize = no', '[www]', "listen = {$this->socket}", 'pm = static', "pm.max_children = {$this->workers}", 'clear_env = no', 'catch_workers_output = yes', 'php_admin_flag[display_errors] = off'];
        foreach ($this->env as $name => $value) {
            $pool[] = "env[{$name}] = \"{$value}\"";
        }
        foreach ($this->ini as $name => $value) {
            $pool[] = "php_admin_value[{$name}] = {$value}";
        }
        file_put_contents("{$this->dir}/fpm.conf", implode("\n", $pool) . "\n");
        $this->process = proc_open([self::binary(), '--nodaemonize', '--fpm-config', "{$this->dir}/fpm.conf", '-c', php_ini_loaded_file() ?: '/dev/null'], [1 => ['file', '/dev/null', 'w'], 2 => ['file', "{$this->dir}/stderr.log", 'w']], $pipes);
        for ($deadline = microtime(true) + 5; !file_exists($this->socket); usleep(10_000)) {
            if (microtime(true) > $deadline) {
                throw new \RuntimeException('php-fpm did not start: ' . @file_get_contents("{$this->dir}/stderr.log"));
            }
        }
    }

    public function stop(): void
    {
        if ($this->process !== null) {
            proc_terminate($this->process);
            proc_close($this->process);
            $this->process = null;
        }
        foreach (glob("{$this->dir}/*") ?: [] as $file) {
            @unlink($file);
        }
        @rmdir($this->dir);
    }

    /**
     * Sends one request and waits for its response to finish.
     *
     * @param array<string, string> $headers
     *
     * @return array{status: int, headers: string, body: string, seconds: float, firstByte: float}
     */
    public function request(string $script, string $method = 'GET', array $headers = [], string $body = '', string $path = ''): array
    {
        return $this->read($this->send($script, $method, $headers, $body, $path));
    }

    /**
     * Sends many requests at once, then waits for each.
     *
     * @param list<array{script: string, method?: string, headers?: array<string, string>, body?: string, path?: string}> $requests
     *
     * @return list<array{status: int, headers: string, body: string, seconds: float, firstByte: float}>
     */
    public function concurrently(array $requests): array
    {
        $open = array_map(fn (array $r) => $this->send($r['script'], $r['method'] ?? 'GET', $r['headers'] ?? [], $r['body'] ?? '', $r['path'] ?? ''), $requests);

        return array_map($this->read(...), $open);
    }

    /** @return array{resource, float} */
    private function send(string $script, string $method, array $headers, string $body, string $path): array
    {
        $script = (string) realpath($script);
        $socket = stream_socket_client('unix://' . $this->socket, $code, $message, 5);
        $params = ['REQUEST_METHOD' => $method, 'SCRIPT_FILENAME' => $script, 'SCRIPT_NAME' => '/' . basename($script), 'REQUEST_URI' => $path === '' ? '/' . basename($script) : $path, 'QUERY_STRING' => (string) parse_url($path, PHP_URL_QUERY), 'SERVER_PROTOCOL' => 'HTTP/1.1', 'CONTENT_LENGTH' => (string) strlen($body), 'CONTENT_TYPE' => $headers['Content-Type'] ?? ''];
        foreach ($headers as $name => $value) {
            $params['HTTP_' . strtoupper(str_replace('-', '_', $name))] = $value;
        }
        $start = microtime(true);
        fwrite($socket, $this->record(self::FCGI_BEGIN, pack('nCx5', 1, 0)) . $this->record(self::FCGI_PARAMS, $this->pairs($params)) . $this->record(self::FCGI_PARAMS, '') . $this->record(self::FCGI_STDIN, $body) . $this->record(self::FCGI_STDIN, ''));

        return [$socket, $start];
    }

    /** @param array{resource, float} $open */
    private function read(array $open): array
    {
        [$socket, $start] = $open;
        $out = '';
        $firstByte = 0.0;
        while (true) {
            $head = $this->take($socket, 8);
            ['type' => $type, 'length' => $length, 'padding' => $padding] = unpack('Cversion/Ctype/nid/nlength/Cpadding/Creserved', $head);
            $content = $this->take($socket, $length);
            $this->take($socket, $padding);
            if ($type === self::FCGI_STDOUT) {
                $firstByte = $firstByte ?: microtime(true) - $start;
                $out .= $content;
            } elseif ($type === self::FCGI_END) {
                break;
            }
        }
        $seconds = microtime(true) - $start;
        fclose($socket);
        [$headers, $body] = explode("\r\n\r\n", $out, 2) + ['', ''];
        preg_match('/^Status: (\d{3})/mi', $headers, $m);

        return ['status' => (int) ($m[1] ?? 200), 'headers' => $headers, 'body' => $body, 'seconds' => $seconds, 'firstByte' => $firstByte];
    }

    /** @param resource $socket */
    private function take($socket, int $length): string
    {
        $bytes = '';
        while (strlen($bytes) < $length) {
            $part = fread($socket, $length - strlen($bytes));
            if ($part === false || $part === '') {
                throw new \RuntimeException('php-fpm closed the connection: ' . @file_get_contents("{$this->dir}/stderr.log"));
            }
            $bytes .= $part;
        }

        return $bytes;
    }

    private function record(int $type, string $content): string
    {
        return pack('CCnnCx', 1, $type, 1, strlen($content), 0) . $content;
    }

    /** @param array<string, string> $params */
    private function pairs(array $params): string
    {
        $length = static fn (int $n): string => $n < 128 ? chr($n) : pack('N', $n | 0x80000000);
        $out = '';
        foreach ($params as $name => $value) {
            $out .= $length(strlen($name)) . $length(strlen($value)) . $name . $value;
        }

        return $out;
    }

    private static function binary(): string
    {
        // Only the php-fpm of the PHP running the tests: another version would test a different PHP.
        $beside = dirname(PHP_BINARY, 2) . '/sbin/php-fpm';
        $packaged = '/usr/sbin/php-fpm' . PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION;

        return is_executable($beside) || !is_executable($packaged) ? $beside : $packaged;
    }
}
