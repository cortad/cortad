package com.cortad;

import java.util.List;
import java.util.Locale;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What CORTAD_MASK=health masks on top of {@link Pii}: js/health.mjs's list, written as it is there and
 * applied in its order, one pattern at a time. Each pattern is (cue)(value): the cue stays, the value goes.
 * The word edge is spelled out in ASCII as {@link Pii} spells it, and Java's {@code \d} is ASCII already.
 * test/fixtures/health.json holds the texts every runtime must mask alike.
 */
final class Health {
    private static final String UPPER = "A-Z\\u00C0-\\u00D6\\u00D8-\\u00DE";
    private static final String LETTER = "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F'\\u2019-";
    private static final String LOWER = "a-z\\u00DF-\\u00F6\\u00F8-\\u00FF";
    private static final String WORD = "[" + UPPER + "](?:\\.|[" + LETTER + "]*)";
    private static final String CAPITALIZED = WORD + "(?:[ \\t]{1,8}" + WORD + "){0,3}";
    private static final String NAME = "(?:" + CAPITALIZED + "|[" + LOWER + "][" + LETTER + "]*(?:[ \\t]{1,8}[" + LOWER + "][" + LETTER + "]*)?)";
    private static final String MONTH = "(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\\.?";
    private static final String DAY = "\\d{1,2}(?:st|nd|rd|th)?";
    private static final String OVER_89 = "(?:9\\d|1[0-4]\\d)";

    static final List<Pii.Kind> KINDS = List.of(
            new Pii.Kind("url", "()(\\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\\.)[^ \\t\\r\\n\"'<>]{0,2048}[^ \\t\\r\\n\"'<>.,;:!?)\\]])"),
            new Pii.Kind("id", "(\\b(?:MRN|NHS|NPI|VIN|[Mm]edical[ \\t]{1,8}[Rr]ecord|[Mm]ember|[Pp]olicy|[Aa]ccount|[Aa]cct|[Ll]icen[cs]e|[Pp]atient|[Cc]laim|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \\t]{1,8}[Pp]lan|[Cc]ertificate|[Ss]erial|[Pp]late)(?:[ \\t]{0,8}(?:ID|Id|id|[Nn]o\\.?|[Nn]umber|#))?[ \\t]{0,8}[:#=]?[ \\t]{0,8})(\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\\d[A-Za-z0-9-]{1,40})"),
            new Pii.Kind("id", "()(\\b[A-Za-z]{0,3}\\d{6,}\\b)"),
            new Pii.Kind("date", "()(\\b(?:\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}(?:T\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2}))\\b)"),
            new Pii.Kind("date", "()(\\b(?:" + MONTH + "[ \\t]{1,8}" + DAY + "(?:,?[ \\t]{1,8}\\d{4})?|" + DAY + "[ \\t]{1,8}(?:of[ \\t]{1,8})?" + MONTH + "(?:,?[ \\t]{1,8}\\d{4})?|" + MONTH + ",?[ \\t]{1,8}\\d{4})\\b)"),
            new Pii.Kind("age", "()(\\b" + OVER_89 + "[ \\t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{0,8}[Oo]ld)?\\b)"),
            new Pii.Kind("age", "(\\b[Aa]ged?[ \\t]{0,8}:?[ \\t]{0,8})(" + OVER_89 + "\\b)"),
            new Pii.Kind("address", "()(\\b\\d{1,6}[A-Za-z]?[ \\t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \\t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\\b\\.?)"),
            new Pii.Kind("address", "(\\b(?:(?:ZIP|[Zz]ip)(?:[ \\t]?[Cc]ode)?|[Pp]ost(?:al)?[ \\t]?[Cc]ode)[ \\t]{0,8}:?[ \\t]{0,8})(\\d{5}(?:-\\d{4})?\\b|[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]?\\d[A-Z]{2}\\b)"),
            new Pii.Kind("address", "()(\\b[A-Z]{2}[ \\t]{1,8}\\d{5}(?:-\\d{4})?\\b|\\b[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]\\d[A-Z]{2}\\b)"),
            new Pii.Kind("name", "(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{1,8})(" + CAPITALIZED + ")"),
            new Pii.Kind("name", "(\\b(?:[Mm]y[ \\t]{1,8}name[ \\t]{1,8}is|[Mm]y[ \\t]{1,8}name's|[Nn]ame[ \\t]{1,8}is|[Cc]all[ \\t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{0,8}[Nn]ame[ \\t]{0,8}[:=]|[Pp]atient[ \\t]{0,8}[:=]|[Ss]urname[ \\t]{0,8}[:=]?)[ \\t]{0,8})(" + NAME + ")"),
            new Pii.Kind("name", "(\\b(?:I[ \\t]{1,8}am|I'm|I\\u2019m|[Tt]his[ \\t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{1,8}you)[ \\t]{0,8},?[ \\t]{1,8})(" + CAPITALIZED + ")"));

    private record Compiled(Pattern pattern, String replacement) {}

    private static final List<Compiled> COMPILED = KINDS.stream()
            .map(k -> new Compiled(Pii.compile(k.pattern()), "$1[redacted:" + k.label() + "]"))
            .toList();

    /** A value under one of these keys is the identifier itself, whatever it reads as. */
    private record Key(String label, Pattern pattern) {}

    private static final List<Key> KEYS = List.of(
            new Key("name", Pattern.compile("(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)")),
            new Key("date", Pattern.compile("(?:dob|dateofbirth|birthdate|birthday)")),
            new Key("address", Pattern.compile("(?:address(?:line\\d?)?|streetaddress|street|city|town|zip|zipcode|postalcode|postcode)")),
            new Key("id", Pattern.compile("(?:mrn|medicalrecordnumber|nhsnumber|memberid|policynumber|insuranceid)")));
    private static final Pattern KEY_SEPARATORS = Pattern.compile("[ _-]");
    private static final Pattern KEYED_TEXT = Pattern.compile("(\"([A-Za-z][A-Za-z0-9_ -]{0,39})\"[ \\t]*:[ \\t]*\")([^\"\\\\\\n]+)");

    private Health() {}

    /** The label a value under this key is masked whole as, or null. Keys compare without case, "_", "-" or spaces. */
    static String keyed(String key) {
        if (key == null || key.length() > 40) {
            return null;
        }
        String plain = KEY_SEPARATORS.matcher(key).replaceAll("").toLowerCase(Locale.ROOT);
        return KEYS.stream().filter(k -> k.pattern().matcher(plain).matches()).map(Key::label).findFirst().orElse(null);
    }

    /** Masks one string of words already scrubbed. A text too deep for the regex engine goes whole. */
    static String mask(String text) {
        if (text.length() < 2) {
            return text;
        }
        try {
            String out = KEYED_TEXT.matcher(text).replaceAll(Health::keyedValue);
            for (Compiled c : COMPILED) {
                out = c.pattern().matcher(out).replaceAll(c.replacement());
            }
            return out;
        } catch (StackOverflowError tooDeep) {
            return Mask.UNREADABLE;
        }
    }

    /** A JSON key and its string value written out as text lose the value when the key names an identifier. */
    private static String keyedValue(MatchResult m) {
        String label = keyed(m.group(2));
        return Matcher.quoteReplacement(label == null ? m.group() : m.group(1) + "[redacted:" + label + "]");
    }
}
