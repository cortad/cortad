package com.cortad;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Reads JSON text one token at a time. {@link #value} builds the whole tree for small texts;
 * {@link JsonMask} walks the tokens itself, so a large body is never held as objects.
 */
final class JsonReader {
    static final int MOST_DEPTH = 256;
    private static final String[] WORDS = {"true", "false", "null"};

    private final String s;
    private int at;

    JsonReader(String s) {
        this.s = s;
    }

    /** Where the cursor stands in the text. */
    int position() {
        return at;
    }

    IllegalArgumentException fail() {
        return new IllegalArgumentException("not JSON at " + at);
    }

    void space() {
        while (at < s.length() && " \t\r\n".indexOf(s.charAt(at)) >= 0) {
            at++;
        }
    }

    /** The next character after any space, or a failure at the end of the text. */
    char next() {
        space();
        if (at >= s.length()) {
            throw fail();
        }
        return s.charAt(at);
    }

    /** Fails unless only space is left. */
    void end() {
        space();
        if (at < s.length()) {
            throw fail();
        }
    }

    boolean peek(char c) {
        if (at < s.length() && s.charAt(at) == c) {
            at++;
            return true;
        }
        return false;
    }

    void expect(char c) {
        if (!peek(c)) {
            throw fail();
        }
    }

    boolean peekAfterSpace(char c) {
        space();
        return peek(c);
    }

    void expectAfterSpace(char c) {
        space();
        expect(c);
    }

    /** The string at the cursor, unescaped. */
    String string() {
        at++;
        StringBuilder out = new StringBuilder();
        while (at < s.length()) {
            char c = s.charAt(at++);
            if (c == '"') {
                return out.toString();
            }
            if (c < 0x20) {
                throw fail();
            }
            out.append(c == '\\' ? escape() : c);
        }
        throw fail();
    }

    /** A number, {@code true}, {@code false} or {@code null}, as written. */
    String literal() {
        int start = skipLiteral();
        return s.substring(start, at);
    }

    /** Copies a literal as written, without making a string of it. */
    void copyLiteral(StringBuilder out) {
        int start = skipLiteral();
        out.append(s, start, at);
    }

    private int skipLiteral() {
        int start = at;
        for (String word : WORDS) {
            if (s.startsWith(word, at)) {
                at += word.length();
                return start;
            }
        }
        peek('-');
        if (!peek('0')) {
            digitsOnly();
        }
        if (peek('.')) {
            digitsOnly();
        }
        if (peek('e') || peek('E')) {
            if (!peek('+')) {
                peek('-');
            }
            digitsOnly();
        }
        return start;
    }

    Object value(int depth) {
        if (depth > MOST_DEPTH) {
            throw fail();
        }
        return switch (next()) {
            case '{' -> object(depth);
            case '[' -> array(depth);
            case '"' -> string();
            default -> new Json.Raw(literal());
        };
    }

    private Object object(int depth) {
        Map<String, Object> map = new LinkedHashMap<>();
        at++;
        space();
        if (peek('}')) {
            return map;
        }
        do {
            if (next() != '"') {
                throw fail();
            }
            String key = string();
            space();
            expect(':');
            map.put(key, value(depth + 1));
            space();
        } while (peek(','));
        expect('}');
        return map;
    }

    private Object array(int depth) {
        List<Object> list = new ArrayList<>();
        at++;
        space();
        if (peek(']')) {
            return list;
        }
        do {
            list.add(value(depth + 1));
            space();
        } while (peek(','));
        expect(']');
        return list;
    }

    private char escape() {
        if (at >= s.length()) {
            throw fail();
        }
        char c = s.charAt(at++);
        return switch (c) {
            case '"', '\\', '/' -> c;
            case 'b' -> '\b';
            case 'f' -> '\f';
            case 'n' -> '\n';
            case 'r' -> '\r';
            case 't' -> '\t';
            case 'u' -> unicode();
            default -> throw fail();
        };
    }

    private char unicode() {
        if (at + 4 > s.length()) {
            throw fail();
        }
        try {
            char c = (char) Integer.parseInt(s.substring(at, at + 4), 16);
            at += 4;
            return c;
        } catch (NumberFormatException e) {
            throw fail();
        }
    }

    private void digitsOnly() {
        int from = at;
        while (at < s.length() && s.charAt(at) >= '0' && s.charAt(at) <= '9') {
            at++;
        }
        if (at == from) {
            throw fail();
        }
    }
}
