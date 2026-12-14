<?php

declare(strict_types=1);

namespace Cortad;

/**
 * What CORTAD_MASK=health masks on top of Mask's list, and the words an app hides on a turn: js/health.mjs's
 * list and rules. Mask reads bytes, so \b and \d stay ASCII as JavaScript's are; the Latin letters
 * js/health.mjs spells as code point ranges are spelled here as their UTF-8 bytes. test/fixtures/health.json
 * holds the texts every runtime must mask alike.
 *
 * @internal
 */
final class Health
{
    /** U+0041-005A and U+00C0-00D6, U+00D8-00DE. */
    private const UPPER = '(?:[A-Z]|\xC3[\x80-\x96\x98-\x9E])';

    /** U+00DF-00F6, U+00F8-00FF and a-z. */
    private const LOWER = '(?:[a-z]|\xC3[\x9F-\xB6\xB8-\xBF])';

    /** A-Z, a-z, U+00C0-00D6, U+00D8-00F6, U+00F8-024F, the apostrophes and the hyphen. */
    private const LETTER = "(?:[A-Za-z'-]|\\xC3[\\x80-\\x96\\x98-\\xB6\\xB8-\\xBF]|[\\xC4-\\xC8][\\x80-\\xBF]|\\xC9[\\x80-\\x8F]|\\xE2\\x80\\x99)";

    private const MONTH = '(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\.?';
    private const DAY = '\d{1,2}(?:st|nd|rd|th)?';
    private const OVER_89 = '(?:9\d|1[0-4]\d)';

    /** A cue's tail and the values a cue names, as js/health.mjs spells them; # is escaped for the delimiter. */
    private const SUFFIX = '(?:[ \t]{0,8}(?:ID|Id|id|[Nn]o\.?|[Nn]umber|\#))?[ \t]{0,8}[:\#=]?[ \t]{0,8}';
    private const NUMBERED = '[ \t]{0,8}(?:ID|[Nn]o\.?|[Nn]umber|\#)';
    private const NUMBER = '\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\d[A-Za-z0-9-]{1,40}';
    private const PLATE = '\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}[ -]?\d[A-Za-z0-9-]{1,40}';
    private const DIALED = '\+?\(?\d[\d \t().-]{5,24}\d';
    private const SCRUBBED = '\(?\[redacted:(?:phone|card|ssn|iban)\]';
    private const MEDIA = '/[A-Za-z0-9.+-]{1,40};base64,[A-Za-z0-9+/=_:\[\]-]*';
    private const MBI = 'AC-HJKMNP-RT-Y';
    private const HEX = '[0-9A-Fa-f]{1,4}';

    /** U+0041-005A, a-z, 0-9, U+00C0-00D6, U+00D8-00F6, U+00F8-024F, as code points for a /u pattern. */
    private const LATIN = 'A-Za-z0-9\x{00C0}-\x{00D6}\x{00D8}-\x{00F6}\x{00F8}-\x{024F}';

    /** A JSON key written out as text, and what ends a value that is neither a string, an object nor a list. */
    private const KEY = '#"([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t\r\n]*:[ \t\r\n]*#';
    private const LEFT = ['', '""', 'null', 'true', 'false'];
    private const ENDS = ",}] \t\r\n";

    private const KEYS = [
        'name' => '#\A(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)?name|patient)\z#',
        'date' => '#\A(?:dob|dod|dateofbirth|birthdate|birthday|dateofdeath|deathdate|admissiondate|admitdate|dischargedate)\z#',
        'address' => '#\A(?:(?:home|mailing|street)?address(?:line\d?)?|street|city|town|county|precinct|zip|zipcode|postalcode|postcode|latitude|longitude|lat|lng|lon|geo|geolocation|coordinates)\z#',
        'phone' => '#\A(?:phone|phonenumber|telephone|tel|mobile|mobilenumber|cellphone)\z#',
        'fax' => '#\A(?:fax|faxnumber)\z#',
        'email' => '#\A(?:email|emailaddress)\z#',
        'ssn' => '#\A(?:ssn|socialsecuritynumber)\z#',
        'mrn' => '#\A(?:mrn|medicalrecordnumber|patientid|nhsnumber)\z#',
        'health-plan' => '#\A(?:memberid|membernumber|policynumber|policyid|insuranceid|insurancenumber|subscriberid|groupnumber|beneficiaryid|healthplanid|mbi|medicareid|medicaidid|claimnumber|claimid)\z#',
        'account' => '#\A(?:accountnumber|acctnumber|bankaccount|iban|cardnumber)\z#',
        'license' => '#\A(?:licen[cs]enumber|drivers?licen[cs]e|passport|passportnumber|certificatenumber|npi|dea)\z#',
        'vehicle' => '#\A(?:vin|licen[cs]eplate|plate|platenumber|vehicleid)\z#',
        'device' => '#\A(?:serial|serialnumber|deviceid|udi|imei|macaddress)\z#',
        'ip' => '#\A(?:ip|ipaddress)\z#',
        'biometric' => '#\A(?:fingerprint|voiceprint|faceprint|biometric|biometrics)\z#',
        'photo' => '#\A(?:photo|photograph|picture|avatar|headshot|selfie|portrait|profilephoto|profilepicture)\z#',
        'id' => '#\A(?:username|nationalid|governmentid|taxid)\z#',
    ];

    /** A bare `name` stays where it names a tool, a function, an error or a signal, as js/health.mjs says. */
    private const TOOL_KEYS = ['arguments', 'input', 'parameters', 'args', 'input_schema', 'inputSchema', 'response'];
    private const TOOL_TYPES = ['function', 'tool', 'tool_use', 'function_call', 'tool-call'];
    private const NAMING = ['error', 'function', 'signals'];

    private const MOST_HIDDEN = 100;
    private const LONGEST = 200;

    /** @var list<array{string, string}>|null */
    private static ?array $patterns = null;

    /** The label a value under this key is masked whole as, or null. Keys compare without case, "_", "-" or spaces. */
    public static function keyed(string $key): ?string
    {
        if (strlen($key) > 40) {
            return null;
        }
        $plain = self::plain($key);
        foreach (self::KEYS as $label => $pattern) {
            if (preg_match($pattern, $plain)) {
                return $label;
            }
        }

        return null;
    }

    /** keyed, for a key of $holder, an object found under $at: a bare name that names a tool gives none. */
    public static function keyedIn(string $key, \stdClass|array $holder, string $at): ?string
    {
        $label = self::keyed($key);

        return $label === 'name' && self::plain($key) === 'name' && self::names((array) $holder, $at) ? null : $label;
    }

    /** @param array<array-key, mixed> $fields */
    private static function names(array $fields, string $at): bool
    {
        $type = $fields['type'] ?? null;
        if (in_array($at, self::NAMING, true) || (is_string($type) && in_array($type, self::TOOL_TYPES, true))) {
            return true;
        }
        foreach (self::TOOL_KEYS as $key) {
            if (array_key_exists($key, $fields) && self::toolValue($key, $fields[$key])) {
                return true;
            }
        }

        return false;
    }

    private static function toolValue(string $key, mixed $value): bool
    {
        return Mask::isObject($value) || ($key === 'arguments' && is_string($value));
    }

    private static function toolStart(string $key, string $c): bool
    {
        return $c === '{' || ($key === 'arguments' && $c === '"');
    }

    private static function plain(string $key): string
    {
        return strtolower(str_replace([' ', '_', '-'], '', $key));
    }

    public static function mask(string $text): string
    {
        if (strlen($text) < 2) {
            return $text;
        }
        $text = self::keyedText($text);
        foreach (self::patterns() as [$pattern, $to]) {
            $text = preg_replace($pattern, $to, $text) ?? Mask::UNREADABLE;
        }

        return $text;
    }

    /**
     * JSON written out as text: the value under a key keyed names goes whole, as js/health.mjs's keyedText:
     * a string, a number, or an object or a list with all it holds, and one cut short runs to the end.
     */
    private static function keyedText(string $text): string
    {
        if (!str_contains($text, '"')) {
            return $text;
        }
        $out = '';
        $from = $at = 0;
        $tools = null;
        while (($found = preg_match(self::KEY, $text, $m, PREG_OFFSET_CAPTURE, $at)) === 1) {
            $at = $m[0][1] + strlen($m[0][0]);
            $label = self::keyed($m[1][0]);
            if ($label === 'name' && self::plain($m[1][0]) === 'name' && isset(($tools ??= self::toolNames($text))[$m[0][1]])) {
                $label = null;
            }
            $end = $label === null ? $at : self::valueEnd($text, $at);
            if (in_array(substr($text, $at, $end - $at), self::LEFT, true)) {
                continue;
            }
            $out .= substr($text, $from, $at - $from) . "\"[redacted:{$label}]\"";
            $from = $at = $end;
        }
        if ($found === false) {
            return Mask::UNREADABLE;
        }

        return $from === 0 ? $text : $out . substr($text, $from);
    }

    private static function valueEnd(string $text, int $at): int
    {
        $size = strlen($text);
        $first = $text[$at] ?? '';
        if ($first === '"') {
            for ($i = $at + 1; $i < $size; $i++) {
                if ($text[$i] === '\\') {
                    $i++;
                } elseif ($text[$i] === '"') {
                    return $i + 1;
                }
            }

            return $size;
        }
        if ($first === '{' || $first === '[') {
            $depth = 0;
            for ($i = $at; $i < $size; $i++) {
                $c = $text[$i];
                if ($c === '"') {
                    $i = self::valueEnd($text, $i) - 1;
                } elseif ($c === '{' || $c === '[') {
                    $depth++;
                } elseif (($c === '}' || $c === ']') && --$depth === 0) {
                    return $i + 1;
                }
            }

            return $size;
        }

        return $at + strcspn($text, self::ENDS, $at);
    }

    /**
     * Where JSON text names a tool, as js/health.mjs's toolNames: the offset of each bare "name" key whose
     * object holds one of TOOL_KEYS with an object after it (or a string after "arguments"), or a type in
     * TOOL_TYPES. Braces are counted outside strings.
     *
     * @return array<int, true>
     */
    private static function toolNames(string $text): array
    {
        $found = [];
        $open = [[[], false]];
        $close = static function (array $frame) use (&$found): void {
            if ($frame[1]) {
                $found += array_fill_keys($frame[0], true);
            }
        };
        $size = strlen($text);
        for ($i = strcspn($text, '"{}'); $i < $size; $i = $next + strcspn($text, '"{}', $next)) {
            $next = $i + 1;
            if ($text[$i] === '{') {
                $open[] = [[], false];
            } elseif ($text[$i] === '}') {
                if (count($open) > 1) {
                    $close(array_pop($open));
                }
            } else {
                $next = self::valueEnd($text, $i);
                $colon = self::after($text, $next);
                if (($text[$colon] ?? '') === ':') {
                    $key = substr($text, $i + 1, max(0, $next - $i - 2));
                    $top = count($open) - 1;
                    if (self::plain($key) === 'name') {
                        $open[$top][0][] = $i;
                    } elseif (in_array($key, self::TOOL_KEYS, true) && !$open[$top][1]) {
                        $open[$top][1] = self::toolStart($key, $text[self::after($text, $colon + 1)] ?? '');
                    } elseif ($key === 'type' && !$open[$top][1]) {
                        $open[$top][1] = in_array(self::stringAt($text, self::after($text, $colon + 1)), self::TOOL_TYPES, true);
                    }
                }
            }
        }
        foreach ($open as $frame) {
            $close($frame);
        }

        return $found;
    }

    private static function after(string $text, int $at): int
    {
        return $at + strspn($text, " \t\r\n", $at);
    }

    private static function stringAt(string $text, int $at): ?string
    {
        return ($text[$at] ?? '') === '"' ? substr($text, $at + 1, max(0, self::valueEnd($text, $at) - $at - 2)) : null;
    }

    private static function cued(string $cues, ?string $value = null): string
    {
        $value ??= self::SCRUBBED . '|' . self::NUMBER;

        return '(\b(?:' . $cues . ')' . self::SUFFIX . ')(' . $value . ')';
    }

    /**
     * Adds what Cortad::hide was given to a turn's hidden words. False when one did not fit: past the
     * 100th, or cut at 200 characters. A phrase that is not UTF-8 is read as Latin-1, so it is still masked.
     *
     * @param array<string, true> $words
     * @param array<mixed> $phrases
     */
    public static function hide(array &$words, array $phrases): bool
    {
        $fit = true;
        array_walk_recursive($phrases, static function (mixed $phrase) use (&$words, &$fit): void {
            $phrase = is_string($phrase) ? self::trim(self::utf8($phrase)) : '';
            if ($phrase === '' || !preg_match('/\A.{0,' . self::LONGEST . '}/su', $phrase, $m)) {
                return;
            }
            if (strlen($m[0]) < strlen($phrase)) {
                $fit = false;
            }
            if (count($words) < self::MOST_HIDDEN || isset($words[$m[0]])) {
                $words[$m[0]] = true;
            } else {
                $fit = false;
            }
        });

        return $fit;
    }

    private static function utf8(string $text): string
    {
        if (preg_match('//u', $text)) {
            return $text;
        }

        return (string) preg_replace_callback('/[\x80-\xFF]/', static fn (array $b): string => chr(0xC0 | ord($b[0]) >> 6) . chr(0x80 | ord($b[0]) & 0x3F), $text);
    }

    /**
     * The mask for the words an app hid on a turn: each whole phrase and each word of it, two letters or
     * more, wherever it stands as a word, in any case. Null when there are none. A text that is not UTF-8
     * cannot be read for them, and goes as unreadable.
     *
     * @param array<string, true> $words
     * @return (\Closure(string): string)|null
     */
    public static function hidden(array $words): ?\Closure
    {
        $every = [];
        foreach (array_keys($words) as $phrase) {
            $phrase = self::trim((string) $phrase);
            foreach ([$phrase, ...(preg_split('/\s+/u', $phrase) ?: [])] as $word) {
                $length = (int) preg_match_all('/./su', $word);
                if ($length >= 2) {
                    $every[] = [$word, $length];
                }
            }
        }
        if ($every === []) {
            return null;
        }
        usort($every, static fn (array $a, array $b): int => $b[1] <=> $a[1]);
        $alternatives = implode('|', array_unique(array_map(static fn (array $w): string => preg_quote($w[0], '#'), $every)));
        $pattern = '#(?<![' . self::LATIN . '])(?:' . $alternatives . ')(?![' . self::LATIN . '])#iu';

        return static fn (string $text): string => preg_replace($pattern, '[redacted:hidden]', $text) ?? Mask::UNREADABLE;
    }

    /** JavaScript's trim: Unicode's spaces at either end. */
    private static function trim(string $text): string
    {
        return preg_replace('/\A\s+|\s+\z/u', '', $text) ?? '';
    }

    /** @return list<array{string, string}> */
    private static function patterns(): array
    {
        if (self::$patterns !== null) {
            return self::$patterns;
        }
        $word = self::UPPER . '(?:\.|' . self::LETTER . '*)';
        $capitalized = "{$word}(?:[ \\t]{1,8}{$word}){0,3}";
        $name = '(?:' . $capitalized . '|' . self::LOWER . self::LETTER . '*(?:[ \t]{1,8}' . self::LOWER . self::LETTER . '*)?)';
        [$month, $day, $over89] = [self::MONTH, self::DAY, self::OVER_89];
        [$scrubbed, $numbered, $media, $mbi, $hex] = [self::SCRUBBED, self::NUMBERED, self::MEDIA, self::MBI, self::HEX];
        $list = [
            ['url', '()(\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\.)[^ \t\r\n"\'<>]{0,2048}[^ \t\r\n"\'<>.,;:!?)\]])'],
            ['photo', "()(\\bdata:(?:image|video){$media})"],
            ['biometric', "()(\\bdata:audio{$media})"],
            ['biometric', '(\b(?:[Ff]ingerprint|[Ff]ace[ \t]?print|[Vv]oice[ \t]?print|[Rr]etinal?[ \t]{1,8}scan|[Ii]ris[ \t]{1,8}scan|[Bb]iometric)(?:[ \t]{1,8}(?:ID|[Tt]emplate|[Hh]ash|[Dd]ata))?[ \t]{0,8}[:=][ \t]{0,8})([^ \t\r\n"\',;]{4,2048})'],
            ['fax', self::cued('FAX|[Ff]ax', $scrubbed . '|' . self::DIALED)],
            ['phone', self::cued('PHONE|[Pp]hone|[Tt]elephone|TEL|[Tt]el\.?|[Mm]obile|[Cc]ell[ \t]?[Pp]hone|[Cc]ontact[ \t]{1,8}[Nn]umber', self::DIALED)],
            ['ssn', self::cued('SSN|[Ss]ocial[ \t]{1,8}[Ss]ecurity', '\d{3}[ \t-]?\d{2}[ \t-]?\d{4}\b')],
            ['mrn', self::cued('MRN|NHS|[Mm]edical[ \t]{1,8}[Rr]ecords?|[Pp]atient')],
            ['health-plan', self::cued("[Mm]ember|[Pp]olicy|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \\t]{1,8}[Pp]lan|[Cc]laim|MBI|[Mm]edica(?:re|id){$numbered}|[Gg]roup{$numbered}")],
            ['health-plan', "()(\\b[1-9][{$mbi}][{$mbi}0-9]\\d-?[{$mbi}][{$mbi}0-9]\\d-?[{$mbi}]{2}\\d{2}\\b)"],
            ['account', self::cued('[Aa]ccount|[Aa]cct|[Ii]nvoice')],
            ['vehicle', self::cued("VIN|[Vv]ehicle|[Ll]icen[cs]e[ \\t]{1,8}[Pp]late|[Pp]late|[Rr]egistration{$numbered}", $scrubbed . '|' . self::PLATE)],
            ['license', self::cued('[Ll]icen[cs]e|[Cc]ertificate|[Pp]assport|DEA|NPI')],
            ['device', self::cued('[Ss]erial|S/N|SN|[Dd]evice|UDI|IMEI')],
            ['device', '()(\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\b)'],
            ['ip', "()(\\b(?:{$hex}:){7}{$hex}\\b|\\b(?:{$hex}:){1,7}:{$hex}(?::{$hex}){0,6}\\b)"],
            ['id', self::cued("ID|[Ii]dentifier|[Cc]ase{$numbered}|[Rr]eference{$numbered}|[Tt]ax{$numbered}", self::NUMBER)],
            ['id', '()(\b[A-Za-z]{0,3}\d{6,}\b)'],
            ['vehicle', '()(\b[A-HJ-NPR-Z0-9]{8}[0-9X][A-HJ-NPR-Z0-9]{2}\d{6}\b)'],
            ['date', '()(\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}(?:T\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b)'],
            ['date', "()(\\b(?:{$month}[ \\t]{1,8}{$day}(?:,?[ \\t]{1,8}\\d{4})?|{$day}[ \\t]{1,8}(?:of[ \\t]{1,8})?{$month}(?:,?[ \\t]{1,8}\\d{4})?|{$month},?[ \\t]{1,8}\\d{4})\\b)"],
            ['date', '(\b(?:[Aa]dmitted|[Dd]ischarged|[Dd]ied|[Bb]orn|DOB|[Dd]ate[ \t]{1,8}of[ \t]{1,8}(?:[Bb]irth|[Dd]eath|[Aa]dmission|[Dd]ischarge|[Ss]ervice))(?:[ \t]{1,8}on)?[ \t]{0,8}:?[ \t]{0,8})(\d{1,2}[/-]\d{1,2}\b)'],
            ['age', "()(\\b{$over89}[ \\t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{0,8}[Oo]ld)?\\b)"],
            ['age', "(\\b[Aa]ged?[ \\t]{0,8}:?[ \\t]{0,8})({$over89}\\b)"],
            ['address', '()(\b\d{1,6}[A-Za-z]?[ \t]{1,8}(?:[A-Z0-9][A-Za-z0-9.\'-]*[ \t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\b\.?)'],
            ['address', '(\b(?:(?:ZIP|[Zz]ip)(?:[ \t]?[Cc]ode)?|[Pp]ost(?:al)?[ \t]?[Cc]ode)[ \t]{0,8}:?[ \t]{0,8})(\d{5}(?:-\d{4})?\b|[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}\b)'],
            ['address', '()(\b[A-Z]{2}[ \t]{1,8}\d{5}(?:-\d{4})?\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)'],
            ['address', "(\\b(?:[Cc]ity|[Tt]own|[Cc]ounty|[Pp]recinct)[ \\t]{0,8}[:=][ \\t]{0,8}|\\b(?:[Ll]ives?|[Ll]iving|[Rr]esides?|[Rr]esiding)[ \\t]{1,8}in[ \\t]{1,8})({$capitalized})"],
            ['address', "()(\\b(?:{$word}[ \\t]{1,8}){1,3}(?:County|Parish|Borough)\\b)"],
            ['name', "(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{1,8})({$capitalized})"],
            ['name', "(\\b(?:[Mm]y[ \\t]{1,8}name[ \\t]{1,8}is|[Mm]y[ \\t]{1,8}name's|[Nn]ame[ \\t]{1,8}is|[Cc]all[ \\t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{0,8}[Nn]ame[ \\t]{0,8}[:=]|[Pp]atient[ \\t]{0,8}[:=]|[Ss]urname[ \\t]{0,8}[:=]?)[ \\t]{0,8})({$name})"],
            ['name', "(\\b(?:I[ \\t]{1,8}am|I'm|I\\xE2\\x80\\x99m|[Tt]his[ \\t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{1,8}you)[ \\t]{0,8},?[ \\t]{1,8})({$capitalized})"],
        ];

        return self::$patterns = array_map(static fn (array $p): array => ['#' . $p[1] . '#', '${1}[redacted:' . $p[0] . ']'], $list);
    }
}
