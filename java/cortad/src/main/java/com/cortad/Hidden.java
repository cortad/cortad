package com.cortad;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * The words an app hides on a turn ({@link Cortad#hide}): each whole phrase and each word of it, two
 * characters or more, masked wherever it stands as a word, in any case, as js/health.mjs's hidden. They
 * stay in the app and never leave it.
 */
final class Hidden {
    static final int MOST = 100;
    static final int LONGEST = 200;

    /**
     * Only a Latin letter or a digit beside a match makes it part of a longer word: scripts written
     * without spaces between words, Chinese say, are masked wherever the words stand.
     */
    private static final String LATIN = "A-Za-z0-9\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F";
    private static final Pattern EDGES = Pattern.compile("^[" + Pii.SPACE + "]+|[" + Pii.SPACE + "]+$");
    private static final Pattern SPACES = Pattern.compile("[" + Pii.SPACE + "]+");

    private final Pattern words;

    private Hidden(Pattern words) {
        this.words = words;
    }

    /**
     * Adds what hide was given to a turn's phrases: at most {@link #MOST}, each cut to {@link #LONGEST}
     * characters. False when one did not fit: past the hundredth, or cut.
     */
    static boolean add(Set<String> held, String... phrases) {
        boolean fit = true;
        for (String p : phrases) {
            String trimmed = p == null ? "" : trim(p);
            if (trimmed.isEmpty()) {
                continue;
            }
            boolean cut = trimmed.codePointCount(0, trimmed.length()) > LONGEST;
            String phrase = cut ? trimmed.substring(0, trimmed.offsetByCodePoints(0, LONGEST)) : trimmed;
            if (held.size() < MOST || held.contains(phrase)) {
                held.add(phrase);
                fit &= !cut;
            } else {
                fit = false;
            }
        }
        return fit;
    }

    /** The mask for a turn's phrases, or null when none is long enough to hide. */
    static Hidden of(Collection<String> phrases) {
        Set<String> all = new LinkedHashSet<>();
        for (String phrase : phrases) {
            String p = trim(phrase);
            if (longEnough(p)) {
                all.add(p);
            }
            for (String w : SPACES.split(p)) {
                if (longEnough(w)) {
                    all.add(w);
                }
            }
        }
        if (all.isEmpty()) {
            return null;
        }
        List<String> longestFirst = new ArrayList<>(all);
        longestFirst.sort(Comparator.comparingInt((String w) -> w.codePointCount(0, w.length())).reversed());
        String alternatives = String.join("|", longestFirst.stream().map(Pattern::quote).toList());
        return new Hidden(Pattern.compile("(?<![" + LATIN + "])(?:" + alternatives + ")(?![" + LATIN + "])",
                Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE));
    }

    String mask(String text) {
        return words.matcher(text).replaceAll("[redacted:hidden]");
    }

    /** Trimmed of JavaScript's spaces, which Java's {@code strip} does not all count. */
    private static String trim(String text) {
        return EDGES.matcher(text).replaceAll("");
    }

    private static boolean longEnough(String word) {
        return word.codePointCount(0, word.length()) >= 2;
    }
}
