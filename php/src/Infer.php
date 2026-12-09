<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Who is talking and in which conversation, read when the request ends from what it already
 * carries, as the npm package reads it (js/infer.mjs). The body was read only for this and is never
 * sent.
 *
 * @internal
 */
final class Infer
{
    private const CONVERSATION_KEYS = ['conversationId', 'conversation_id', 'sessionId', 'session_id', 'chatId', 'chat_id', 'threadId', 'thread_id', 'convoId', 'convo_id'];
    private const IN_PATH = '#/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|\z)#';
    private const SESSION = '#(?:\A|;\s*)(__session|__Secure-authjs\.session-token|authjs\.session-token|__Secure-next-auth\.session-token|next-auth\.session-token|sb-access-token|connect\.sid|sessionid|session|sid)=([^;]{8,})#';
    private const VISIT = '/\A[0-9a-f-]{8,64}\z/';

    public static function apply(Turn $turn, Inbound $in): void
    {
        $body = $in->json();
        if ($turn->user === '') {
            [$turn->user, $turn->userSource] = self::person($in, $body);
        }
        if ($turn->conversation === '') {
            [$turn->conversation, $turn->conversationSource] = self::conversation($in, $body);
        }
        foreach ([$in->visit, $in->cookie('cortad_visit')] as $visit) {
            if (preg_match(self::VISIT, $visit)) {
                $turn->visit = $visit;
                break;
            }
        }
    }

    /** @return array{string, string} */
    private static function person(Inbound $in, array $body): array
    {
        if (self::fits($in->user)) {
            return [$in->user, 'header'];
        }
        $named = self::firstId($body['userId'] ?? null, $body['user_id'] ?? null, is_string($body['user'] ?? null) ? $body['user'] : null);
        if ($named !== '') {
            return [$named, 'body'];
        }
        if (($subject = self::subject($in->authorization)) !== '') {
            return [$subject, 'token'];
        }
        if (!preg_match(self::SESSION, $in->cookie, $m) || strlen($m[2]) > 4096) {
            return ['', ''];
        }
        $value = urldecode($m[2]);
        if (($subject = self::subject('Bearer ' . $value)) !== '') {
            return [$subject, 'token'];
        }

        return [$m[1] . ':' . $value, 'session'];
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

    /** The subject of a bearer JSON Web Token, read without verifying it: it names a person for grouping only. */
    private static function subject(string $header): string
    {
        if (strlen($header) > 8192 || strlen($header) < 8 || strcasecmp(substr($header, 0, 7), 'bearer ') !== 0) {
            return '';
        }
        $parts = explode('.', trim(substr($header, 7)));
        if (count($parts) !== 3) {
            return '';
        }
        $raw = base64_decode(strtr(rtrim($parts[1], '='), '-_', '+/'), true);
        $claims = $raw === false ? null : json_decode($raw, true, 512, JSON_BIGINT_AS_STRING);

        return is_array($claims) ? self::firstId($claims['sub'] ?? null, $claims['user_id'] ?? null, $claims['uid'] ?? null, $claims['id'] ?? null) : '';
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

    private static function fits(string $id): bool
    {
        return $id !== '' && strlen($id) <= Limits::ID;
    }
}
