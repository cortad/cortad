package com.cortad;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Secrets and personal identifiers: the list js/pii.mjs holds, in its order, in one pattern so each
 * text is read once. Java's regular expressions have the lookbehind two of them use, so they are
 * ported as written. The one difference is the word edge: JDK 17 to 18 treat accented letters as
 * word characters in a boundary and JavaScript never does, so the edge is spelled out in ASCII.
 */
final class Pii {
    record Kind(String label, String pattern) {}

    private static final String WORD_EDGE = "(?:(?<=\\w)(?!\\w)|(?<!\\w)(?=\\w))";
    /** JavaScript's {@code \s}, which Java's is not: Unicode spaces count, as in js/pii.mjs. */
    static final String SPACE =
            "\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF";

    static final List<Kind> KINDS = List.of(
            new Kind("key", "-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\\s\\S]{0,8192}?-----END [A-Z ]{0,40}PRIVATE KEY-----"),
            new Kind("jwt", "\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}"),
            new Kind("aws", "\\b(?:AKIA|ASIA|AIDA|AROA|AGPA)[0-9A-Z]{16}\\b"),
            new Kind("github", "\\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\\b"),
            new Kind("slack", "\\bxox[abposr]-[A-Za-z0-9-]{10,}"),
            new Kind("gcp", "\\bAIza[0-9A-Za-z_-]{35}\\b"),
            new Kind("apikey", "\\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}"),
            new Kind("auth", "\\b[Bb][Ee][Aa][Rr][Ee][Rr][" + SPACE + "]+[A-Za-z0-9._~+/=-]{12,}"),
            new Kind("url-cred", "(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}://[^" + SPACE + "/@:]{1,256}:[^" + SPACE + "/@]{1,256}@"),
            new Kind("email", "(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\\.[A-Za-z0-9-]{1,63})*\\.[A-Za-z]{2,24}\\b"),
            new Kind("ssn", "\\b\\d{3}-\\d{2}-\\d{4}\\b"),
            new Kind("card", "\\b\\d(?:[ -]?\\d){12,18}\\b"),
            new Kind("iban", "\\b[A-Z]{2}\\d{2}[A-Z0-9]{11,30}\\b"),
            new Kind("phone", "\\+\\d[\\d ()-]{6,}\\d|\\b\\(?\\d{3}\\)?[ .-]\\d{3}[ .-]\\d{4}\\b|\\b0[1-9](?:[ -]?\\d){7,10}\\b"),
            new Kind("ip", "\\b\\d{1,3}(?:\\.\\d{1,3}){3}\\b"),
            new Kind("token", "[A-Za-z0-9_-]{32,}"));

    record Span(String label, int start, int end) {}

    private static final Pattern ANY = alternation(KINDS);
    private static final List<Kind> AFTER_CARD = KINDS.subList(KINDS.stream().map(Kind::label).toList().indexOf("card") + 1, KINDS.size());
    private static final Pattern AT_START = alternation(AFTER_CARD);
    private static final Pattern DATE_HOUR = Pattern.compile("[0-9]{2}-[0-9]{2}-[0-9]{4} [0-9]{1,2}");

    private Pii() {}

    /** One kind's pattern alone, with the word edges the whole list uses. */
    static Pattern only(String label) {
        return compile(KINDS.stream().filter(k -> k.label().equals(label)).findFirst().orElseThrow().pattern());
    }

    /** A pattern written for JavaScript, its word edges spelled in ASCII. */
    static Pattern compile(String pattern) {
        return Pattern.compile(pattern.replace("\\b", WORD_EDGE));
    }

    private static Pattern alternation(List<Kind> kinds) {
        return compile(String.join("|", kinds.stream().map(k -> "(" + k.pattern() + ")").toList()));
    }

    /**
     * Each span of text to mask, in order. A card candidate that fails the Luhn check is not masked as a
     * card. The kinds after card are tried at its start, and the scan goes on from the first separator
     * inside it, so a number at its start or inside it is still found, as in 415-555-0100 1234,
     * order 12345 123-45-6789 and on 05-12-2026 07 92 00 45 66. Spans that overlap are masked as one, under
     * the label of the first, so a date written right before a number can be masked with it:
     * on 05-12-2026 07 92 00 45 66 gives on [redacted:phone].
     */
    static List<Span> spans(String text) {
        List<Span> found = new ArrayList<>();
        Matcher m = ANY.matcher(text);
        int at = 0;
        while (m.find(at)) {
            String label = label(KINDS, m);
            at = m.end();
            if ("card".equals(label) && !luhn(m.group())) {
                // Transparent bounds let the word edges see the text before the candidate.
                Matcher first = AT_START.matcher(text).region(m.start(), text.length()).useTransparentBounds(true);
                if (first.lookingAt()) {
                    add(found, text, label(AFTER_CARD, first), first.start(), first.end());
                }
                at = m.start() + separator(m.group());
            } else {
                add(found, text, label, m.start(), m.end());
            }
        }
        return found;
    }

    private static String label(List<Kind> kinds, Matcher m) {
        int i = 0;
        while (m.start(i + 1) < 0) {
            i++;
        }
        return kinds.get(i).label();
    }

    /**
     * Adds a span to found, joined to the last one if they overlap, unless it is a phone match that is
     * part of a number or a date.
     */
    private static void add(List<Span> found, String text, String label, int start, int end) {
        if ("phone".equals(label) && (insideNumber(text, start) || dateAndTime(text, start, end))) {
            return;
        }
        int last = found.size() - 1;
        if (last >= 0 && start < found.get(last).end()) {
            Span joined = found.get(last);
            found.set(last, new Span(joined.label(), joined.start(), Math.max(joined.end(), end)));
            return;
        }
        found.add(new Span(label, start, end));
    }

    /** The offset of the first separator in a card candidate, or its length if it has none. */
    private static int separator(String candidate) {
        for (int i = 0; i < candidate.length(); i++) {
            if (candidate.charAt(i) == ' ' || candidate.charAt(i) == '-') {
                return i;
            }
        }
        return candidate.length();
    }

    /**
     * Whether a phone match at {@code at} starts with 0 right after a digit and a ".", as the fraction of
     * 0.0123456789 does: the rest of a number, left as it is. Anything else, "Tel.0792004566" included,
     * is masked.
     */
    private static boolean insideNumber(String text, int at) {
        if (at < 2 || text.charAt(at) != '0' || text.charAt(at - 1) != '.') {
            return false;
        }
        char c = text.charAt(at - 2);
        return c >= '0' && c <= '9';
    }

    /**
     * Whether a phone match is exactly dd-mm-yyyy and an hour, followed by a ":", as a date and its time
     * are in 05-11-2026 09:15. 07-92-004566 is masked.
     */
    private static boolean dateAndTime(String text, int start, int end) {
        return end < text.length() && text.charAt(end) == ':' && DATE_HOUR.matcher(text).region(start, end).matches();
    }

    /** A card number is one only if its digits pass the Luhn check. */
    private static boolean luhn(String digits) {
        int sum = 0;
        boolean doubled = false;
        int count = 0;
        for (int i = digits.length() - 1; i >= 0; i--) {
            char c = digits.charAt(i);
            if (c < '0' || c > '9') {
                continue;
            }
            int v = c - '0';
            if (doubled) {
                v *= 2;
                if (v > 9) {
                    v -= 9;
                }
            }
            sum += v;
            doubled = !doubled;
            count++;
        }
        return count >= 13 && sum % 10 == 0;
    }
}
