<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

/** PHP's built-in web server, the one `php artisan serve` runs: it has no way to finish a response before the script ends. */
final class BuiltIn
{
    /** @var resource */
    private $process;
    private int $port;

    /**
     * @param array<string, string> $env
     * @param array<string, string> $ini
     */
    public function __construct(string $root, array $env, array $ini = [])
    {
        $probe = stream_socket_server('tcp://127.0.0.1:0');
        $this->port = (int) parse_url('tcp://' . stream_socket_get_name($probe, false), PHP_URL_PORT);
        fclose($probe);
        $flags = [];
        foreach ($ini as $name => $value) {
            array_push($flags, '-d', "{$name}={$value}");
        }
        $this->process = proc_open([PHP_BINARY, ...$flags, '-S', "127.0.0.1:{$this->port}", '-t', $root], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, null, $env + ['PATH' => (string) getenv('PATH')]);
        for ($deadline = microtime(true) + 5; !@fsockopen('127.0.0.1', $this->port) && microtime(true) < $deadline; usleep(20_000)) {
        }
    }

    public function stop(): void
    {
        proc_terminate($this->process);
        proc_close($this->process);
    }

    /** @return array{body: string, firstByte: float, seconds: float} seconds from the request until the first byte of the body, and until the connection closed */
    public function get(string $path): array
    {
        $socket = stream_socket_client("tcp://127.0.0.1:{$this->port}", $code, $message, 5);
        $start = microtime(true);
        fwrite($socket, "GET {$path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        $received = '';
        $firstByte = 0.0;
        while (!feof($socket)) {
            $received .= (string) fread($socket, 8192);
            if ($firstByte === 0.0 && ($at = strpos($received, "\r\n\r\n")) !== false && strlen($received) > $at + 4) {
                $firstByte = microtime(true) - $start;
            }
        }
        fclose($socket);

        return ['body' => substr($received, (int) strpos($received, "\r\n\r\n") + 4), 'firstByte' => $firstByte, 'seconds' => microtime(true) - $start];
    }
}
