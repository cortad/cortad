<?php

declare(strict_types=1);

namespace Cortad;

/**
 * The HTTP proxy an https delivery goes through, as the process environment names it. Only the
 * process's own environment is read: $_SERVER holds what a request's headers can set.
 *
 * @internal
 */
final class Proxy
{
    /** The proxy's address, or null when HTTPS_PROXY is unset or NO_PROXY names the host. */
    public static function for(string $host): ?string
    {
        $proxy = self::env('HTTPS_PROXY');
        if ($proxy === '' || self::excluded(strtolower($host), self::env('NO_PROXY'))) {
            return null;
        }

        return $proxy;
    }

    private static function excluded(string $host, string $list): bool
    {
        foreach (explode(',', strtolower($list)) as $entry) {
            $entry = trim($entry);
            $domain = ltrim($entry, '*.');
            if ($entry === '*' || $domain !== '' && ($host === $domain || str_ends_with($host, ".{$domain}"))) {
                return true;
            }
        }

        return false;
    }

    private static function env(string $name): string
    {
        foreach ([$name, strtolower($name)] as $variable) {
            $value = getenv($variable);
            if (is_string($value) && $value !== '') {
                return trim($value);
            }
        }

        return '';
    }
}
