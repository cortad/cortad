<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Which outbound requests are model calls: a POST whose path ends as a model API's does, so a
 * compatible, proxied or self-hosted endpoint is seen without a list. test/fixtures/paths.json holds
 * the cases every runtime is tested on.
 *
 * @internal
 */
final class ModelPath
{
    private const ENDINGS = [
        '/completions', '/responses', '/messages', ':generateContent', ':streamGenerateContent',
        ':rawPredict', ':streamRawPredict', '/api/chat', '/api/generate', '/v2/chat', '/v1/chat',
        '/generate', '/generate_stream',
    ];

    public static function matches(string $method, string $path, string $host): bool
    {
        if ($method !== 'POST') {
            return false;
        }
        foreach (self::ENDINGS as $ending) {
            if (str_ends_with($path, $ending)) {
                return true;
            }
        }
        if (str_contains($path, '/model/') && preg_match('~/model/[^/]+/(?:converse|converse-stream|invoke|invoke-with-response-stream)\z~', $path)) {
            return true;
        }
        if (!str_starts_with($path, '/models/')) {
            return false;
        }
        $colon = strrpos($host, ':');
        if ($colon !== false && !str_contains(substr($host, $colon), ']')) {
            $host = substr($host, 0, $colon);
        }

        return (bool) preg_match('~(?:\A|\.)api-inference\.huggingface\.co\z~', $host);
    }
}
