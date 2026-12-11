<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Who is talking and in which conversation, read when the request ends from what it already
 * carries, as the npm package reads it (js/infer.mjs). The person is the header the app's own gateway
 * sets, where CORTAD_USER_HEADER names it: nothing else a client sends names anyone. The body was read
 * only for the conversation and is never sent.
 *
 * @internal
 */
final class Infer
{
    private const CONVERSATION_KEYS = ['conversationId', 'conversation_id', 'sessionId', 'session_id', 'chatId', 'chat_id', 'threadId', 'thread_id', 'convoId', 'convo_id'];
    private const IN_PATH = '#/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|\z)#';
    private const VISIT = '/\A[0-9a-f-]{8,64}\z/';
    private const VISIT_LANGUAGE = '/(?:\A|,)[ \t]*x-cortad-([0-9a-f]{8})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{8})[ \t]*(?:,|\z)/';

    public static function apply(Turn $turn, Inbound $in): void
    {
        $body = $in->json();
        if ($turn->user === '' && self::once($in->user)) {
            [$turn->user, $turn->userSource] = [$in->user, 'header'];
        }
        if ($turn->conversation === '') {
            [$turn->conversation, $turn->conversationSource] = self::conversation($in, $body);
        }
        // The page tag's visit: its header on the page's own server; on the app's other hosts a
        // Content-Language entry x-cortad- and its 32 hex digits in four groups of 8, a valid BCP 47 tag
        // CORS lets through unasked; or its cookie, up to the first dot, where the app sends credentials. Any
        // site's page can send that Content-Language unasked too, so it counts only on a request the browser
        // marks as from the app's own site, which page script cannot fake.
        $sameSite = in_array($in->site, ['same-origin', 'same-site'], true);
        $language = $sameSite && preg_match(self::VISIT_LANGUAGE, $in->language, $m) === 1 ? "$m[1]-$m[2]-$m[3]-$m[4]-$m[5]$m[6]" : '';
        foreach ([$in->visit, $language, explode('.', $in->cookie('cortad_visit'), 2)[0]] as $visit) {
            if (preg_match(self::VISIT, $visit)) {
                $turn->visit = $visit;
                break;
            }
        }
    }

    /** @return array{string, string} */
    private static function conversation(Inbound $in, array $body): array
    {
        foreach (self::CONVERSATION_KEYS as $key) {
            if (($id = self::firstId($body[$key] ?? null)) !== '') {
                return [$id, 'request'];
            }
        }
        if (is_array($body['messages'] ?? null) && array_is_list($body['messages']) && ($id = self::firstId($body['id'] ?? null)) !== '') {
            return [$id, 'request'];
        }
        parse_str($in->query, $query);
        foreach (self::CONVERSATION_KEYS as $key) {
            if (is_string($query[$key] ?? null) && self::fits($query[$key])) {
                return [$query[$key], 'request'];
            }
        }
        if (preg_match(self::IN_PATH, $in->path, $m)) {
            return [$m[1], 'request'];
        }

        return ['', ''];
    }

    private static function firstId(mixed ...$candidates): string
    {
        foreach ($candidates as $candidate) {
            if (is_string($candidate) && self::fits($candidate)) {
                return $candidate;
            }
            if (is_int($candidate)) {
                return (string) $candidate;
            }
            if (is_float($candidate)) {
                return rtrim(rtrim(sprintf('%.14F', $candidate), '0'), '.');
            }
        }

        return '';
    }

    /**
     * Whether the person's header arrived once. PHP-FPM and Apache join a repeated header with commas
     * before PHP sees it, and a gateway that appends leaves the client's copy in the join, so one with a
     * comma names no one.
     */
    private static function once(string $header): bool
    {
        return self::fits($header) && !str_contains($header, ',');
    }

    private static function fits(string $id): bool
    {
        return $id !== '' && strlen($id) <= Limits::ID;
    }
}
