package com.cortad;

/**
 * Rewrites JSON text with its string values masked, token by token: memory stays near the size of the
 * text, where a tree of objects would be thirty times it. Keys are left as they are; each string value
 * goes through the {@link Values} of the object it is in, with the name it is under.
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
            public Values under(String key) {
                return this;
            }
        };

        String string(String key, String text);

        /** The values under key, in whatever it holds. */
        Values under(String key);

        /** The text every number here leaves as, or null to leave numbers as written. */
        default String numbers() {
            return null;
        }
    }

    private final JsonReader in;
    private final StringBuilder out;

    private JsonMask(String text) {
        this.in = new JsonReader(text);
        this.out = new StringBuilder(text.length());
    }

    /** @throws IllegalArgumentException when text is not one whole JSON value */
    static String of(String text, Values values) {
        JsonMask rewriter = new JsonMask(text);
        rewriter.value(0, "", values);
        rewriter.in.end();
        return rewriter.out.toString();
    }

    private void value(int depth, String key, Values values) {
        if (depth > JsonReader.MOST_DEPTH) {
            throw in.fail();
        }
        switch (in.next()) {
            case '{' -> object(depth, values);
            case '[' -> array(depth, values);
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

    private void object(int depth, Values values) {
        in.expect('{');
        out.append('{');
        if (!in.peekAfterSpace('}')) {
            do {
                if (in.next() != '"') {
                    throw in.fail();
                }
                String name = in.string();
                Json.quote(out, name);
                in.expectAfterSpace(':');
                out.append(':');
                value(depth + 1, name, values.under(name));
            } while (comma());
            in.expectAfterSpace('}');
        }
        out.append('}');
    }

    private void array(int depth, Values values) {
        in.expect('[');
        out.append('[');
        if (!in.peekAfterSpace(']')) {
            do {
                value(depth + 1, "", values);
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
