<?php

declare(strict_types=1);

namespace Cortad;

/**
 * What the environment says: the key, where Cortad is, and the release the app was built from.
 *
 * @internal
 */
final class Settings
{
    public const KEY_PREFIX = 'ct_ing_';

    private const RELEASE_VARS = ['VERCEL_GIT_COMMIT_SHA', 'CF_PAGES_COMMIT_SHA', 'RENDER_GIT_COMMIT', 'RAILWAY_GIT_COMMIT_SHA', 'SOURCE_VERSION', 'GITHUB_SHA', 'K_REVISION'];

    /** The variable as the process has it, or as the app's own loader left it in $_ENV or $_SERVER. */
    public static function env(string $name): string
    {
        $value = getenv($name);
        if (is_string($value) && $value !== '') {
            return $value;
        }
        foreach ([$_ENV, $_SERVER] as $bag) {
            if (isset($bag[$name]) && is_string($bag[$name])) {
                return $bag[$name];
            }
        }

        return '';
    }

    /**
     * The header the app's own gateway sets to the person it signed in, where the app names one in
     * CORTAD_USER_HEADER, as $_SERVER keys it. A client can send any header, so none is read unless the
     * app says so.
     */
    public static function userHeader(): string
    {
        $name = trim(self::env('CORTAD_USER_HEADER'));
        if ($name === '') {
            return '';
        }
        if (!preg_match('/\A[A-Za-z0-9-]{1,64}\z/', $name)) {
            Guard::warn('user header', 'CORTAD_USER_HEADER is not a header name, so no person is read from requests.');

            return '';
        }

        return 'HTTP_' . strtoupper(str_replace('-', '_', $name));
    }

    /**
     * CORTAD_MASK=health masks a health conversation's identifiers too (Health). Any other value turns it
     * on as well, with a warning: a misspelled opt-in must not send what it meant to mask.
     */
    public static function health(): bool
    {
        $value = strtolower(trim(self::env('CORTAD_MASK')));
        if ($value === '') {
            return false;
        }
        if ($value !== 'health') {
            Guard::warn('mask', 'CORTAD_MASK is set but is not "health", so health masking is on anyway. Set it to health to silence this, or unset it to turn masking off.');
        }

        return true;
    }

    public static function truthy(string $value): bool
    {
        return in_array(strtolower($value), ['1', 'true', 'yes'], true);
    }

    public static function release(): string
    {
        foreach (self::RELEASE_VARS as $name) {
            if (($value = self::env($name)) !== '') {
                return $value;
            }
        }

        return '';
    }

    /**
     * Cortad, or this machine for a review copy; anything else is refused, so an environment
     * variable can never send a conversation somewhere else.
     */
    public static function api(string $raw): ?string
    {
        $parts = parse_url($raw === '' ? 'https://cortad.com' : $raw);
        if (!is_array($parts) || !isset($parts['scheme'], $parts['host'])) {
            return null;
        }
        $scheme = strtolower($parts['scheme']);
        $host = strtolower(trim($parts['host'], '[]'));
        $port = $parts['port'] ?? null;
        if (!preg_match('/\A(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|[0-9a-f:]+)\z/', $host) || ($port !== null && ($port < 1 || $port > 65535))) {
            return null;
        }
        $ours = $scheme === 'https' && ($host === 'cortad.com' || str_ends_with($host, '.cortad.com'));
        $local = in_array($host, ['localhost', '127.0.0.1', '::1'], true) && in_array($scheme, ['http', 'https'], true);
        if (!$ours && !$local) {
            return null;
        }
        $authority = str_contains($host, ':') ? "[{$host}]" : $host;

        return $scheme . '://' . $authority . ($port !== null ? ":{$port}" : '') . '/api';
    }
}
