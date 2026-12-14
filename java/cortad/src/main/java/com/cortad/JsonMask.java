package com.cortad;

import java.util.HashSet;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.UnaryOperator;

/**
 * Rewrites JSON text with its string values masked, token by token: memory stays near the size of the
 * text, where a tree of objects would be thirty times it. Each string value goes through the
 * {@link Values} of the object it is in, with the name it is under, and each key through its keys.
 */
final class JsonMask {
    /** How the values in one place of a document are masked. */
    interface Values {
        /** Every value as it was: for reading a document through. */
        Values AS_IS = new Values() {
            @Override
            public String string(String key, String text) {
                return text;
            }

            @Override
            public Values under(String key, BooleanSupplier namesTool) {
                return this;
            }
        };

        String string(String key, String text);

        /** The values under key, in whatever it holds. namesTool says whether the key's object names a tool ({@link Health#keyed(String, BooleanSupplier)}). */
        Values under(String key, BooleanSupplier namesTool);

        /** The text every number here leaves as, or null to leave numbers as written. */
        default String numbers() {
            return null;
        }

        /** How the keys of an object here leave, or null to leave them as written. */
        default UnaryOperator<String> keys() {
            return null;
        }
    }

    private final String text;
    private final JsonReader in;
    private final StringBuilder out;
    private Set<Integer> toolNames;

    private JsonMask(String text) {
        this.text = text;
        this.in = new JsonReader(text);
        this.out = new StringBuilder(text.length());
    }

    /** @throws IllegalArgumentException when text is not one whole JSON value */
    static String of(String text, Values values) {
        JsonMask rewriter = new JsonMask(text);
        rewriter.value(0, "", "", values);
        rewriter.in.end();
        return rewriter.out.toString();
    }

    /** A masked key, told apart by a count from one masked alike before it in the same object. */
    static String keyOf(UnaryOperator<String> keys, String key, Set<String> used) {
        String masked = keys.apply(key);
        String out = masked;
        for (int n = 2; !masked.equals(key) && used.contains(out); n++) {
            out = masked + " " + n;
        }
        used.add(out);
        return out;
    }

    /** key: the name a string here is under. at: the name an object here is under, which a list's items share. */
    private void value(int depth, String key, String at, Values values) {
        if (depth > JsonReader.MOST_DEPTH) {
            throw in.fail();
        }
        switch (in.next()) {
            case '{' -> object(depth, at, values);
            case '[' -> array(depth, at, values);
            case '"' -> {
                String text = in.string();
                Json.quote(out, values.string(key, text));
            }
            default -> literal(values.numbers());
        }
    }

    /** A number, true, false or null, copied as written unless numbers here leave as text. */
    private void literal(String numbers) {
        if (numbers == null) {
            in.copyLiteral(out);
            return;
        }
        String literal = in.literal();
        char first = literal.charAt(0);
        if (first == '-' || (first >= '0' && first <= '9')) {
            Json.quote(out, numbers);
        } else {
            out.append(literal);
        }
    }

    private void object(int depth, String at, Values values) {
        in.expect('{');
        out.append('{');
        UnaryOperator<String> keys = values.keys();
        Set<String> used = keys == null ? null : new HashSet<>();
        if (!in.peekAfterSpace('}')) {
            do {
                if (in.next() != '"') {
                    throw in.fail();
                }
                int where = in.position();
                String name = in.string();
                Json.quote(out, keys == null ? name : keyOf(keys, name, used));
                in.expectAfterSpace(':');
                out.append(':');
                value(depth + 1, name, name, values.under(name, () -> namesTool(at, where)));
            } while (comma());
            in.expectAfterSpace('}');
        }
        out.append('}');
    }

    /** Whether the object holding the key at {@code where} names a tool: read from the whole text once, when first asked. */
    private boolean namesTool(String at, int where) {
        if (Health.naming(at)) {
            return true;
        }
        if (toolNames == null) {
            toolNames = Health.toolNames(text);
        }
        return toolNames.contains(where);
    }

    private void array(int depth, String at, Values values) {
        in.expect('[');
        out.append('[');
        if (!in.peekAfterSpace(']')) {
            do {
                value(depth + 1, "", at, values);
            } while (comma());
            in.expectAfterSpace(']');
        }
        out.append(']');
    }

    private boolean comma() {
        if (!in.peekAfterSpace(',')) {
            return false;
        }
        out.append(',');
        return true;
    }
}
