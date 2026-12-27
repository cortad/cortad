<?php

declare(strict_types=1);

namespace Cortad;

/**
 * What the key gives each request: its id, a time, a nonce used once and an HMAC over them and the
 * body, keyed with the key's SHA-256, which is all Cortad stores. The key never leaves.
 *
 * @internal
 */
final class Signature
{
    private const VERSION = 'v1';

    /** @return array<string, string> */
    public static function headers(string $key, string $body): array
    {
        $timestamp = (string) Clock::ms();
        $nonce = bin2hex(random_bytes(16));
        $signed = implode('.', [self::VERSION, $timestamp, $nonce, hash('sha256', $body)]);

        return [
            'X-Cortad-Key' => substr($key, 0, strlen(Settings::KEY_PREFIX) + 8),
            'X-Cortad-Timestamp' => $timestamp,
            'X-Cortad-Nonce' => $nonce,
            'X-Cortad-Signature' => self::VERSION . '=' . hash_hmac('sha256', $signed, hash('sha256', $key)),
        ];
    }
}
