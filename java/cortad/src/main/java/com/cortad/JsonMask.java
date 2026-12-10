package com.cortad;

import java.util.function.BinaryOperator;

/**
 * Rewrites JSON text with its string values masked, token by token: memory stays near the size of the
 * text, where a tree of objects would be thirty times it. Keys are left as they are; each string value
 * goes through {@code mask} with the name it is under.
 */
final class JsonMask {
    private final JsonReader in;
    private final StringBuilder out;
    private final BinaryOperator<String> mask;

    private JsonMask(String text, BinaryOperator<String> mask) {
        this.in = new JsonReader(text);
        this.out = new StringBuilder(text.length());
        this.mask = mask;
    }

    /** @throws IllegalArgumentException when text is not one whole JSON value */
    static String of(String text, BinaryOperator<String> mask) {
        JsonMask rewriter = new JsonMask(text, mask);
        rewriter.value(0, "");
        rewriter.in.end();
        return rewriter.out.toString();
    }

    private void value(int depth, String key) {
        if (depth > JsonReader.MOST_DEPTH) {
            throw in.fail();
        }
        switch (in.next()) {
            case '{' -> object(depth);
            case '[' -> array(depth);
            case '"' -> {
                String text = in.string();
                Json.quote(out, mask.apply(key, text));
            }
            default -> in.copyLiteral(out);
        }
    }

    private void object(int depth) {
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
                value(depth + 1, name);
            } while (comma());
            in.expectAfterSpace('}');
        }
        out.append('}');
    }

    private void array(int depth) {
        in.expect('[');
        out.append('[');
        if (!in.peekAfterSpace(']')) {
            do {
                value(depth + 1, "");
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
