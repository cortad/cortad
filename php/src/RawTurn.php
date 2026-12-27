<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Reads a finished turn into what crosses the wire: bodies decoded and masked, paths masked, the
 * person and the conversation as the digests every Cortad runtime makes of them. A call whose body no model API reads goes
 * as a step, its body never leaving.
 *
 * @internal
 */
final class RawTurn
{
    private const JSON = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PRESERVE_ZERO_FRACTION;

    /**
     * What the app's id for a person or a conversation leaves as: an HMAC keyed with the API key, of
     * which Cortad keeps only the SHA-256, so no one there can test a guessed id (an email, a phone number).
     */
    public static function digest(string $key, string $kind, string $id): string
    {
        return hash_hmac('sha256', "cortad:{$kind}:{$id}", $key);
    }

    /** The turn as JSON; '' for one none of whose calls was a model call, null for one that cannot be written. */
    public static function encode(Turn $turn, string $release, string $key, bool $health = false): ?string
    {
        $clean = Clean::for($health, $turn->hidden);
        $raw = ['id' => $turn->id(), 'start' => $turn->start];
        if ($turn->conversation !== '') {
            $raw += ['conversation' => self::digest($key, 'conversation', $turn->conversation), 'conversation_source' => $turn->conversationSource];
        }
        if ($turn->user !== '') {
            $raw += ['user' => self::digest($key, 'user', $turn->user), 'user_source' => $turn->userSource];
            if (($traits = People::traitsOf($turn->user)) !== null && $traits !== []) {
                $raw['properties'] = (object) Mask::value($traits, '', $clean);
            }
        }
        $raw += array_filter([
            'end' => $turn->end,
            'status' => $turn->status,
            'aborted' => $turn->aborted,
            'error' => $turn->failure === null ? null : ['name' => $turn->failure['name'], 'message' => $clean->scrub($turn->failure['message'])],
            'visit' => $turn->visit,
            'release' => $release,
            'mask' => $health ? 'health' : null,
        ]);
        if (($text = $turn->delivered->take()) !== '') {
            $raw['delivered'] = ['type' => $turn->deliveredType, 'text' => Mask::body($text, $turn->deliveredType, $clean)];
        }
        $raw['calls'] = [];
        $steps = array_map(static fn (array $step): array => array_replace($step, ['path' => $clean->scrub($step['path'])]), $turn->steps);
        foreach ($turn->calls as $call) {
            $sent = $call->sent->take();
            if ($sent !== '' && !ModelPath::body($call->path, $sent)) {
                $call->got->take();
                $steps[] = ['kind' => 'http', 'method' => 'POST', 'host' => $call->host, 'path' => $clean->scrub($call->path), 'status' => $call->status, 'start' => $call->start, 'end' => $call->end];
                continue;
            }
            $raw['calls'][] = self::call($call, $sent, $clean);
        }
        if ($raw['calls'] === []) {
            return '';
        }
        if ($steps !== []) {
            $raw['steps'] = $steps;
        }
        $json = json_encode($raw, self::JSON);

        return $json === false ? null : $json;
    }

    /** @return array<string, mixed> */
    private static function call(Call $call, string $sent, Clean $clean): array
    {
        $got = self::decoded($call->got->take(), $call->encoding);
        $out = [
            'host' => $call->host,
            'path' => $clean->scrub($call->path),
            'status' => $call->status,
            'sent' => Mask::body($sent, 'application/json', $clean),
            'got' => Mask::body($got, $call->type, $clean),
            'start' => $call->start,
        ];
        $out += array_filter(['type' => $call->type, 'first' => $call->first, 'end' => $call->end]);
        if ($call->failure !== null) {
            $out['error'] = ['name' => $call->failure['name'], 'message' => $clean->scrub($call->failure['message'])];
        }

        return $out;
    }

    /** A body the app received compressed, decompressed within the limit; one in an encoding PHP cannot read goes as nothing. */
    private static function decoded(string $bytes, string $encoding): string
    {
        $out = match (strtolower(trim($encoding))) {
            '', 'identity' => $bytes,
            'gzip', 'x-gzip' => @gzdecode($bytes, Limits::INFLATED),
            'deflate' => @gzuncompress($bytes, Limits::INFLATED) ?: @gzinflate($bytes, Limits::INFLATED),
            default => '',
        };

        return is_string($out) ? $out : '';
    }
}
