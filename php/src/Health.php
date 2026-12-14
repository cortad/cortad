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

    /** U+0041-005A, a-z, 0-9, U+00C0-00D6, U+00D8-00F6, U+00F8-024F, as code points for a /u pattern. */
    private const LATIN = 'A-Za-z0-9\x{00C0}-\x{00D6}\x{00D8}-\x{00F6}\x{00F8}-\x{024F}';

    private const KEYED_TEXT = '#("([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t]*:[ \t]*")([^"\\\\\n]+)#';

    private const KEYS = [
        'name' => '#\A(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)\z#',
        'date' => '#\A(?:dob|dateofbirth|birthdate|birthday)\z#',
        'address' => '#\A(?:address(?:line\d?)?|streetaddress|street|city|town|zip|zipcode|postalcode|postcode)\z#',
        'id' => '#\A(?:mrn|medicalrecordnumber|nhsnumber|memberid|policynumber|insuranceid)\z#',
    ];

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
        $plain = strtolower(str_replace([' ', '_', '-'], '', $key));
        foreach (self::KEYS as $label => $pattern) {
            if (preg_match($pattern, $plain)) {
                return $label;
            }
        }

        return null;
    }

    public static function mask(string $text): string
    {
        if (strlen($text) < 2) {
            return $text;
        }
        $text = preg_replace_callback(self::KEYED_TEXT, static function (array $m): string {
            $label = self::keyed($m[2]);

            return $label === null ? $m[0] : "{$m[1]}[redacted:{$label}]";
        }, $text) ?? Mask::UNREADABLE;
        foreach (self::patterns() as [$pattern, $to]) {
            $text = preg_replace($pattern, $to, $text) ?? Mask::UNREADABLE;
        }

        return $text;
    }

    /**
     * Adds what Cortad::hide was given to a turn's hidden words.
     *
     * @param array<string, true> $words
     * @param array<mixed> $phrases
     * @return array<string, true>
     */
    public static function hide(array $words, array $phrases): array
    {
        array_walk_recursive($phrases, static function (mixed $phrase) use (&$words): void {
            if (!is_string($phrase) || count($words) >= self::MOST_HIDDEN || !preg_match('/\A.{0,' . self::LONGEST . '}/su', self::trim($phrase), $m)) {
                return;
            }
            if ($m[0] !== '') {
                $words[$m[0]] = true;
            }
        });

        return $words;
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
        $list = [
            ['url', '()(\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\.)[^ \t\r\n"\'<>]{0,2048}[^ \t\r\n"\'<>.,;:!?)\]])'],
            ['id', '(\b(?:MRN|NHS|NPI|VIN|[Mm]edical[ \t]{1,8}[Rr]ecord|[Mm]ember|[Pp]olicy|[Aa]ccount|[Aa]cct|[Ll]icen[cs]e|[Pp]atient|[Cc]laim|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \t]{1,8}[Pp]lan|[Cc]ertificate|[Ss]erial|[Pp]late)(?:[ \t]{0,8}(?:ID|Id|id|[Nn]o\.?|[Nn]umber|\#))?[ \t]{0,8}[:\#=]?[ \t]{0,8})(\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\d[A-Za-z0-9-]{1,40})'],
            ['id', '()(\b[A-Za-z]{0,3}\d{6,}\b)'],
            ['date', '()(\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}(?:T\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b)'],
            ['date', "()(\\b(?:{$month}[ \\t]{1,8}{$day}(?:,?[ \\t]{1,8}\\d{4})?|{$day}[ \\t]{1,8}(?:of[ \\t]{1,8})?{$month}(?:,?[ \\t]{1,8}\\d{4})?|{$month},?[ \\t]{1,8}\\d{4})\\b)"],
            ['age', "()(\\b{$over89}[ \\t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{0,8}[Oo]ld)?\\b)"],
            ['age', "(\\b[Aa]ged?[ \\t]{0,8}:?[ \\t]{0,8})({$over89}\\b)"],
            ['address', '()(\b\d{1,6}[A-Za-z]?[ \t]{1,8}(?:[A-Z0-9][A-Za-z0-9.\'-]*[ \t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\b\.?)'],
            ['address', '(\b(?:(?:ZIP|[Zz]ip)(?:[ \t]?[Cc]ode)?|[Pp]ost(?:al)?[ \t]?[Cc]ode)[ \t]{0,8}:?[ \t]{0,8})(\d{5}(?:-\d{4})?\b|[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}\b)'],
            ['address', '()(\b[A-Z]{2}[ \t]{1,8}\d{5}(?:-\d{4})?\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)'],
            ['name', "(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{1,8})({$capitalized})"],
            ['name', "(\\b(?:[Mm]y[ \\t]{1,8}name[ \\t]{1,8}is|[Mm]y[ \\t]{1,8}name's|[Nn]ame[ \\t]{1,8}is|[Cc]all[ \\t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{0,8}[Nn]ame[ \\t]{0,8}[:=]|[Pp]atient[ \\t]{0,8}[:=]|[Ss]urname[ \\t]{0,8}[:=]?)[ \\t]{0,8})({$name})"],
            ['name', "(\\b(?:I[ \\t]{1,8}am|I'm|I\\xE2\\x80\\x99m|[Tt]his[ \\t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{1,8}you)[ \\t]{0,8},?[ \\t]{1,8})({$capitalized})"],
        ];

        return self::$patterns = array_map(static fn (array $p): array => ['#' . $p[1] . '#', '${1}[redacted:' . $p[0] . ']'], $list);
    }
}
