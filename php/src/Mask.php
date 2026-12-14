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
        ['phone', '\+\d[\d ()-]{6,}\d|\b\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\b0[1-9](?:[ -]?\d){7,10}\b'],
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

    private const DATE_HOUR = '/\A[0-9]{2}-[0-9]{2}-[0-9]{4} [0-9]{1,2}\z/';
    private const JSON_OUT = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION;

    private static ?string $pattern = null;

    private static ?string $atStart = null;

    /** @var array<string, true>|null */
    private static ?array $keep = null;

    /** Masks one string of words, where the patterns match in the same bytes with the wide spaces made vertical tabs. */
    public static function scrub(string $text): string
    {
        if (strlen($text) < 7) {
            return $text;
        }
        $seen = preg_replace_callback(self::WIDE_SPACE, static fn (array $space): string => str_repeat("\v", strlen($space[0])), $text);
        $spans = $seen === null ? null : self::spans($seen);
        if ($spans === null) {
            return self::UNREADABLE;
        }
        $out = '';
        $at = 0;
        foreach ($spans as [$label, $start, $end]) {
            $out .= substr($text, $at, $start - $at) . "[redacted:{$label}]";
            $at = $end;
        }

        return $out . substr($text, $at);
    }

    /**
     * Each span of $seen to mask, in order: its label and byte offsets, or null when the patterns could not
     * read it. A card candidate that fails the Luhn check is not masked as a card. The kinds after card are
     * tried at its start, and the scan goes on from the first separator inside it, so a number at its start
     * or inside it is still found, as in 415-555-0100 1234, order 12345 123-45-6789 and
     * on 05-12-2026 07 92 00 45 66. Spans that overlap are masked as one, under the label of the first, so a
     * date written right before a number can be masked with it: on 05-12-2026 07 92 00 45 66 gives
     * on [redacted:phone].
     *
     * @return list<array{string, int, int}>|null
     */
    private static function spans(string $seen): ?array
    {
        $spans = [];
        $at = 0;
        while (($matched = preg_match(self::pattern(), $seen, $match, PREG_OFFSET_CAPTURE | PREG_UNMATCHED_AS_NULL, $at)) === 1) {
            [$value, $start] = $match[0];
            $at = $start + strlen($value);
            $label = self::labelOf(self::PII, $match);
            if ($label === 'card' && !self::luhn($value)) {
                $first = preg_match(self::atStart(), $seen, $match, PREG_OFFSET_CAPTURE | PREG_UNMATCHED_AS_NULL, $start);
                if ($first === false) {
                    return null;
                }
                if ($first === 1) {
                    self::add($spans, $seen, self::labelOf(self::afterCard(), $match), $start, $start + strlen($match[0][0]));
                }
                $at = $start + strcspn($value, ' -');
            } else {
                self::add($spans, $seen, $label, $start, $at);
            }
        }

        return $matched === false ? null : $spans;
    }

    /**
     * @param list<array{string, string}> $kinds
     * @param array<int, array{?string, int}> $match
     */
    private static function labelOf(array $kinds, array $match): string
    {
        $group = 1;
        while ($match[$group][0] === null) {
            $group++;
        }

        return $kinds[$group - 1][0];
    }

    /**
     * Adds a span, joined to the last one if they overlap, unless it is a phone match that is part of a
     * number or a date.
     *
     * @param list<array{string, int, int}> $spans
     */
    private static function add(array &$spans, string $seen, string $label, int $start, int $end): void
    {
        if ($label === 'phone' && (self::insideNumber($seen, $start) || self::dateAndTime($seen, $start, $end))) {
            return;
        }
        $last = count($spans) - 1;
        if ($last >= 0 && $start < $spans[$last][2]) {
            $spans[$last][2] = max($spans[$last][2], $end);

            return;
        }
        $spans[] = [$label, $start, $end];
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

    public static function isObject(mixed $value): bool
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

    /** A phone match that is exactly dd-mm-yyyy and an hour, followed by a ":", is a date and its time, as in 05-11-2026 09:15. 07-92-004566 is masked. */
    private static function dateAndTime(string $text, int $start, int $end): bool
    {
        return ($text[$end] ?? '') === ':' && preg_match(self::DATE_HOUR, substr($text, $start, $end - $start)) === 1;
    }

    /** A phone match that starts with 0 right after a digit and a ".", as the fraction of 0.0123456789 does, is the rest of a number. Anything else, "Tel.0792004566" included, is masked. */
    private static function insideNumber(string $text, int $at): bool
    {
        return $at >= 2 && $text[$at] === '0' && $text[$at - 1] === '.' && str_contains('0123456789', $text[$at - 2]);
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

    /** @return list<array{string, string}> */
    private static function afterCard(): array
    {
        return array_slice(self::PII, array_search('card', array_column(self::PII, 0), true) + 1);
    }

    /** One of the kinds after card, matched at the offset preg_match starts from. */
    private static function atStart(): string
    {
        return self::$atStart ??= '#\G(?:(' . implode(')|(', array_column(self::afterCard(), 1)) . '))#';
    }

    /** @return array<string, true> */
    private static function keep(): array
    {
        return self::$keep ??= array_fill_keys(self::KEEP, true);
    }
}
