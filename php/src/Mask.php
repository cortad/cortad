<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Secrets and personal identifiers, masked in every word a turn carries before it leaves the app:
 * the list js/pii.mjs holds, in its order. Patterns run on bytes, so any text is readable and a
 * failure to read one masks all of it. JavaScript's \s also takes the Unicode spaces, so they are
 * read as vertical tabs, which \s takes and no pattern spells out. A JSON body too heavy to decode in
 * the memory left goes as unreadable.
 *
 * @internal
 */
final class Mask
{
    /** The spaces JavaScript's \s takes beyond ASCII, as UTF-8: U+00A0, U+1680, U+2000-200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF. */
    private const WIDE_SPACE = '#\xC2\xA0|\xE1\x9A\x80|\xE2\x80[\x80-\x8A\xA8\xA9\xAF]|\xE2\x81\x9F|\xE3\x80\x80|\xEF\xBB\xBF#';

    public const UNREADABLE = '[redacted:unreadable]';

    private const PII = [
        ['key', '-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]{0,8192}?-----END [A-Z ]{0,40}PRIVATE KEY-----'],
        ['jwt', '\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}'],
        ['aws', '\b(?:AKIA|ASIA|AIDA|AROA|AGPA)[0-9A-Z]{16}\b'],
        ['github', '\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b'],
        ['slack', '\bxox[abposr]-[A-Za-z0-9-]{10,}'],
        ['gcp', '\bAIza[0-9A-Za-z_-]{35}\b'],
        ['apikey', '\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}'],
        ['auth', '\b[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z0-9._~+/=-]{12,}'],
        ['url-cred', '(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}://[^\s/@:]{1,256}:[^\s/@]{1,256}@'],
        ['email', '(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}\b'],
        ['ssn', '\b\d{3}-\d{2}-\d{4}\b'],
        ['card', '\b\d(?:[ -]?\d){12,18}\b'],
        ['iban', '\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b'],
        ['phone', '\+\d[\d ()-]{6,}\d|\b\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b'],
        ['ip', '\b\d{1,3}(?:\.\d{1,3}){3}\b'],
        ['token', '[A-Za-z0-9_-]{32,}'],
    ];

    /**
     * Names whose values are ids, digests and kinds a mask must never touch (js/encode.mjs). `user` is
     * not one: in a provider's body it is the app's own name for a person, often an email.
     */
    private const KEEP = [
        'id', 'conversation', 'model', 'provider', 'host', 'role', 'type', 'finish', 'method', 'kind', 'name',
        'tool_call_id', 'tool_use_id', 'call_id', 'toolUseId', 'object', 'finish_reason', 'stop_reason', 'finishReason',
        'event', 'index', 'item_id', 'response_id', 'previous_response_id', 'responseId', 'modelVersion', 'status',
        'system_fingerprint',
    ];

    private const JSON_OUT = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION;

    private static ?string $pattern = null;

    /** @var array<string, true>|null */
    private static ?array $keep = null;

    /** Masks one string of words. */
    public static function scrub(string $text): string
    {
        if (strlen($text) < 7) {
            return $text;
        }
        $seen = preg_replace_callback(self::WIDE_SPACE, static fn (array $space): string => str_repeat("\v", strlen($space[0])), $text);
        if ($seen === $text) {
            return preg_replace_callback(self::pattern(), self::replacement(...), $text, -1, $count, PREG_UNMATCHED_AS_NULL) ?? self::UNREADABLE;
        }

        return self::scrubSeen($text, (string) $seen);
    }

    /** Masks where the patterns matched in $seen, the same bytes with the wide spaces made vertical tabs. */
    private static function scrubSeen(string $text, string $seen): string
    {
        if (!preg_match_all(self::pattern(), $seen, $found, PREG_SET_ORDER | PREG_OFFSET_CAPTURE | PREG_UNMATCHED_AS_NULL)) {
            return $text;
        }
        $out = '';
        $at = 0;
        foreach ($found as $match) {
            $out .= substr($text, $at, $match[0][1] - $at) . self::replacement(array_column($match, 0));
            $at = $match[0][1] + strlen($match[0][0]);
        }

        return $out . substr($text, $at);
    }

    /** Masks a body as it crossed the network: JSON value by value, a stream line by line, else words. */
    public static function body(string $bytes, string $type, ?Clean $clean = null): string
    {
        if ($bytes === '') {
            return '';
        }
        $clean ??= Clean::plain();
        $trimmed = trim($bytes);
        $first = $trimmed[0] ?? '';
        if (($first === '{' || $first === '[') && self::decode($trimmed, $value)) {
            return self::encode(self::value($value, '', $clean));
        }
        $lines = str_contains($type, 'event-stream') || str_contains($type, 'ndjson')
            || str_starts_with($trimmed, 'data:') || str_starts_with($trimmed, 'event:') || $first === '{';
        if ($lines) {
            return implode("\n", array_map(static fn (string $line): string => self::line($line, $clean), explode("\n", $bytes)));
        }

        return $clean->scrub($bytes);
    }

    /**
     * Masks a decoded JSON value, or a traits array. The values of the names in KEEP are masked for email
     * addresses alone, and an image or a sound sent inline leaves as its size.
     */
    public static function value(mixed $value, string $key = '', ?Clean $clean = null): mixed
    {
        return self::walk($value, $key, $clean ?? Clean::plain(), $key);
    }

    /** $under: the key the value was found under, which a list passes on to what it holds. */
    private static function walk(mixed $value, string $key, Clean $clean, string $under): mixed
    {
        if (is_string($value)) {
            return self::inline($value, $key) ?? (isset(self::keep()[$key]) ? $clean->kept($value) : $clean->scrub($value));
        }
        if (self::isObject($value)) {
            return self::fields($value, $clean, static fn (mixed $item, string $name): mixed => ($label = $clean->label($name, $value, $under)) !== null
                ? self::whole($item, $label, $clean, $name)
                : self::walk($item, $name, $clean, $name));
        }
        if (is_array($value)) {
            foreach ($value as $i => $item) {
                $value[$i] = self::walk($item, '', $clean, $under);
            }
        }

        return $value;
    }

    /** Everything under a key Health::keyed names, kept names too. A keyed key further down gives its own label. */
    private static function whole(mixed $value, string $label, Clean $clean, string $under): mixed
    {
        if ($value === '') {
            return $value;
        }
        if (is_string($value) || is_int($value) || is_float($value)) {
            return "[redacted:{$label}]";
        }
        if (self::isObject($value)) {
            return self::fields($value, $clean, static fn (mixed $item, string $name): mixed => self::whole($item, Health::keyedIn($name, $value, $under) ?? $label, $clean, $name));
        }
        if (is_array($value)) {
            foreach ($value as $i => $item) {
                $value[$i] = self::whole($item, $label, $clean, $under);
            }
        }

        return $value;
    }

    private static function isObject(mixed $value): bool
    {
        return $value instanceof \stdClass || (is_array($value) && $value !== [] && !array_is_list($value));
    }

    /**
     * An object's fields, each value as $map gives it. Where the clean masks keys, each key but a kept
     * name goes through it, and two masked alike are told apart by a count.
     *
     * @param \stdClass|array<array-key, mixed> $value
     * @param \Closure(mixed, string): mixed $map
     * @return \stdClass|array<array-key, mixed>
     */
    private static function fields(\stdClass|array $value, Clean $clean, \Closure $map): \stdClass|array
    {
        $out = [];
        foreach ($value as $name => $item) {
            $name = (string) $name;
            $out[self::key($name, $clean, $out)] = $map($item, $name);
        }

        return $value instanceof \stdClass ? (object) $out : $out;
    }

    /** @param array<array-key, mixed> $used */
    private static function key(string $name, Clean $clean, array $used): string
    {
        if (!$clean->masksKeys() || isset(self::keep()[$name])) {
            return $name;
        }
        $masked = $out = $clean->key($name);
        for ($n = 2; $masked !== $name && array_key_exists($out, $used); $n++) {
            $out = "{$masked} {$n}";
        }

        return $out;
    }

    /** An image or a sound sent inline, as its size: its bytes never leave the app, as js/capture/read.mjs reads them. */
    private static function inline(string $value, string $key): ?string
    {
        if (strlen($value) <= 2048 || !(preg_match('#\Adata:[\w/+.-]+;base64,#', $value) || ($key === 'data' && preg_match('#\A[A-Za-z0-9+/=\s]+\z#', substr($value, 0, 2048))))) {
            return null;
        }

        return '[inline ' . round(strlen($value) * 3 / 4 / 1024) . ' KB]';
    }

    /** An id or a name can be an email address; masking one leaves every other id as the evaluation needs it. */
    public static function emails(string $value): string
    {
        return preg_replace('/' . self::PII[array_search('email', array_column(self::PII, 0), true)][1] . '/', '[redacted:email]', $value) ?? self::UNREADABLE;
    }

    private static function line(string $line, Clean $clean): string
    {
        $prefix = '';
        $payload = $line;
        if (str_starts_with($line, 'data:')) {
            $prefix = 'data:';
            $payload = substr($line, 5);
            if (str_starts_with($payload, ' ')) {
                $prefix = 'data: ';
                $payload = substr($payload, 1);
            }
        } elseif ($line === '' || str_starts_with($line, 'event:') || str_starts_with($line, 'id:') || $line[0] === ':') {
            return $line;
        }
        $trimmed = rtrim($payload, "\r");
        if (self::decode($trimmed, $value)) {
            return $prefix . self::encode(self::value($value, '', $clean)) . substr($payload, strlen($trimmed));
        }

        return $prefix . $clean->scrub($payload);
    }

    private static function decode(string $json, mixed &$value): bool
    {
        if (!Memory::decodes($json)) {
            $value = self::UNREADABLE;

            return true;
        }
        $value = json_decode($json, false, 512, JSON_BIGINT_AS_STRING);

        return json_last_error() === JSON_ERROR_NONE;
    }

    private static function encode(mixed $value): string
    {
        $json = json_encode($value, self::JSON_OUT | JSON_INVALID_UTF8_SUBSTITUTE);

        return $json === false ? '"' . self::UNREADABLE . '"' : $json;
    }

    private static function replacement(array $match): string
    {
        foreach (self::PII as $i => [$label]) {
            if ($match[$i + 1] === null) {
                continue;
            }

            return $label === 'card' && !self::luhn($match[0]) ? $match[0] : "[redacted:{$label}]";
        }

        return $match[0];
    }

    private static function luhn(string $text): bool
    {
        $digits = preg_replace('/\D/', '', $text);
        $sum = 0;
        $double = false;
        for ($i = strlen($digits) - 1; $i >= 0; $i--) {
            $digit = (int) $digits[$i];
            if ($double && ($digit *= 2) > 9) {
                $digit -= 9;
            }
            $sum += $digit;
            $double = !$double;
        }

        return strlen($digits) >= 13 && $sum % 10 === 0;
    }

    private static function pattern(): string
    {
        return self::$pattern ??= '#(' . implode(')|(', array_column(self::PII, 1)) . ')#';
    }

    /** @return array<string, true> */
    private static function keep(): array
    {
        return self::$keep ??= array_fill_keys(self::KEEP, true);
    }
}
