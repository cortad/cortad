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

    /**
     * A request body a model API reads, as Cortad's reader decides (js/capture/read.mjs): a JSON object
     * with what a provider is asked, and on a path ending /messages, Anthropic's messages and max_tokens,
     * which no chat or mail API's message has. test/fixtures/bodies.json holds the cases.
     */
    public static function body(string $path, string $body): bool
    {
        $v = json_decode($body, true);
        if (!is_array($v) || !str_starts_with(ltrim($body), '{')) {
            return false;
        }
        $list = static fn (string $k): bool => is_array($v[$k] ?? null) && array_is_list($v[$k]);
        if (str_ends_with($path, '/messages')) {
            return $list('messages') && (is_int($v['max_tokens'] ?? null) || is_float($v['max_tokens'] ?? null));
        }

        return $list('messages') || $list('contents') || $list('input') || $list('prompt')
            || is_string($v['input'] ?? null) || is_string($v['prompt'] ?? null)
            || is_string($v['inputs'] ?? null) || is_string($v['inputText'] ?? null) || is_string($v['message'] ?? null);
    }
}
