<?php

declare(strict_types=1);

namespace Cortad;

/**
 * One HTTP POST over a plain socket, so sending needs neither cURL nor allow_url_fopen. It reads only
 * the status line of the answer, and goes through the HTTP proxy HTTPS_PROXY names, as a CONNECT
 * tunnel, unless NO_PROXY names the host.
 *
 * @internal
 */
final class Post
{
    /** What a send may take, connecting and answering together: it runs after the response, but a worker is held for it. */
    public const TIMEOUT = 2.0;

    /**
     * @param array<string, string> $headers
     *
     * @return int|null the status, or null when the request did not complete in time
     */
    public static function send(string $url, array $headers, string $body): ?int
    {
        $parts = parse_url($url);
        if (!is_array($parts) || !isset($parts['scheme'], $parts['host'])) {
            return null;
        }
        $secure = $parts['scheme'] === 'https';
        $host = trim($parts['host'], '[]');
        $named = str_contains($host, ':') ? "[{$host}]" : $host;
        $port = $parts['port'] ?? ($secure ? 443 : 80);
        $authority = $named . (isset($parts['port']) ? ":{$port}" : '');
        $deadline = microtime(true) + self::TIMEOUT;

        $socket = self::connect($secure, $host, $named, $port, $deadline);
        if ($socket === null) {
            return null;
        }
        try {
            $request = 'POST ' . ($parts['path'] ?? '/') . " HTTP/1.1\r\nHost: {$authority}\r\nConnection: close\r\nUser-Agent: cortad-php\r\nContent-Length: " . strlen($body) . "\r\n";
            foreach ($headers as $name => $value) {
                $request .= "{$name}: {$value}\r\n";
            }

            return self::exchange($socket, $request . "\r\n" . $body, $deadline);
        } finally {
            fclose($socket);
        }
    }

    /** @return resource|null */
    private static function connect(bool $secure, string $host, string $named, int $port, float $deadline)
    {
        $context = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true, 'peer_name' => $host]]);
        $proxy = $secure ? Proxy::for($host) : null;
        if ($proxy === null) {
            $socket = @stream_socket_client(($secure ? 'ssl://' : 'tcp://') . "{$named}:{$port}", $code, $reason, self::TIMEOUT, STREAM_CLIENT_CONNECT, $context);

            return $socket === false ? null : $socket;
        }

        return self::tunnel($proxy, "{$named}:{$port}", $context, $deadline);
    }

    /**
     * Opens a TLS connection to $target through an HTTP proxy.
     *
     * @param resource $context
     *
     * @return resource|null
     */
    private static function tunnel(string $proxy, string $target, $context, float $deadline)
    {
        $parts = parse_url(str_contains($proxy, '://') ? $proxy : "http://{$proxy}");
        if (!is_array($parts) || !isset($parts['host']) || ($parts['scheme'] ?? '') !== 'http') {
            return null;
        }
        $address = (str_contains($parts['host'], ':') ? "[{$parts['host']}]" : $parts['host']) . ':' . ($parts['port'] ?? 80);
        $socket = @stream_socket_client("tcp://{$address}", $code, $reason, self::TIMEOUT, STREAM_CLIENT_CONNECT, $context);
        if ($socket === false) {
            return null;
        }
        $auth = isset($parts['user']) ? 'Proxy-Authorization: Basic ' . base64_encode(rawurldecode($parts['user']) . ':' . rawurldecode($parts['pass'] ?? '')) . "\r\n" : '';
        $established = self::exchange($socket, "CONNECT {$target} HTTP/1.1\r\nHost: {$target}\r\n{$auth}\r\n", $deadline, true) === 200
            && @stream_socket_enable_crypto($socket, true, STREAM_CRYPTO_METHOD_TLS_CLIENT) === true;
        if (!$established) {
            fclose($socket);

            return null;
        }

        return $socket;
    }

    /**
     * Writes $bytes and reads the answer's status line; with $headers, reads the answer's headers too.
     *
     * @param resource $socket
     */
    private static function exchange($socket, string $bytes, float $deadline, bool $headers = false): ?int
    {
        for ($sent = 0, $total = strlen($bytes); $sent < $total;) {
            if (microtime(true) >= $deadline) {
                return null;
            }
            self::within($socket, $deadline, 0.0);
            $wrote = @fwrite($socket, substr($bytes, $sent, 65536));
            if ($wrote === false || $wrote === 0) {
                return null;
            }
            $sent += $wrote;
        }
        self::within($socket, $deadline, 0.05);
        $line = @fgets($socket, 256);
        if (!is_string($line) || !preg_match('#\AHTTP/1\.[01] (\d{3})#', $line, $m)) {
            return null;
        }
        while ($headers && is_string($line = @fgets($socket, 8192)) && rtrim($line) !== '') {
            self::within($socket, $deadline, 0.05);
        }

        return (int) $m[1];
    }

    /** @param resource $socket */
    private static function within($socket, float $deadline, float $least): void
    {
        $left = max($deadline - microtime(true), $least);
        stream_set_timeout($socket, (int) $left, (int) (fmod($left, 1) * 1e6));
    }
}
