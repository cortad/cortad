package com.cortad;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Everything a turn carries leaves the app masked: every string of words with the patterns of
 * {@link Pii}, as {@code [redacted:<label>]}. JSON is masked value by value, an event stream or
 * NDJSON line by line, anything else as text.
 */
final class Mask {
    /**
     * Names whose values are ids, digests and kinds a mask must never touch (js/encode.mjs). {@code user} is
     * not one: in a provider's body it is the app's own name for a person, often an email.
     */
    private static final Set<String> KEEP = Set.of(
            "id", "conversation", "model", "provider", "host", "role", "type", "finish", "method", "kind",
            "name", "tool_call_id", "tool_use_id", "call_id", "toolUseId", "object", "finish_reason", "stop_reason",
            "finishReason", "event", "index", "item_id", "response_id", "previous_response_id", "responseId",
            "modelVersion", "status", "system_fingerprint");

    static final String UNREADABLE = "[redacted:text]";
    /** Each private key header makes the key pattern read up to 8 KiB ahead; a text with this many is not one. */
    private static final int MOST_KEY_MARKS = 128;

    private Mask() {}

    /** Masks one string of words. A text too deep for the regex engine goes whole: never sent as it was. */
    static String scrub(String text) {
        if (text.length() < 7) {
            return text;
        }
        if (keyMarks(text) > MOST_KEY_MARKS) {
            return UNREADABLE;
        }
        try {
            return replace(text);
        } catch (StackOverflowError tooDeep) {
            return UNREADABLE;
        }
    }

    private static int keyMarks(String text) {
        int marks = 0;
        for (int at = text.indexOf("PRIVATE KEY-----"); at >= 0 && marks <= MOST_KEY_MARKS; at = text.indexOf("PRIVATE KEY-----", at + 1)) {
            marks++;
        }
        return marks;
    }

    private static String replace(String text) {
        Matcher m = Pii.matcher(text);
        StringBuilder out = null;
        int last = 0;
        while (m.find()) {
            String label = Pii.label(m);
            if (label == null || ("card".equals(label) && !Pii.luhn(m.group()))
                    || ("phone".equals(label) && (Pii.insideNumber(text, m.start()) || Pii.opensWithDate(m.group())))) {
                continue;
            }
            if (out == null) {
                out = new StringBuilder(text.length());
            }
            out.append(text, last, m.start()).append("[redacted:").append(label).append(']');
            last = m.end();
        }
        if (out == null) {
            return text;
        }
        return out.append(text, last, text.length()).toString();
    }

    /** Masks a body as it crossed the network. */
    static String body(byte[] bytes, String type) {
        String text = new String(bytes, StandardCharsets.UTF_8);
        String t = text.strip();
        if (t.isEmpty()) {
            return "";
        }
        char first = t.charAt(0);
        if (first == '{' || first == '[') {
            String json = json(t);
            if (json != null) {
                return json;
            }
        }
        String kind = type == null ? "" : type;
        boolean byLine = kind.contains("event-stream") || kind.contains("ndjson") || first == '{'
                || t.startsWith("data:") || t.startsWith("event:");
        return byLine ? lines(text) : scrub(text);
    }

    private static String lines(String text) {
        String[] lines = text.split("\n", -1);
        for (int i = 0; i < lines.length; i++) {
            lines[i] = line(lines[i]);
        }
        return String.join("\n", lines);
    }

    private static String line(String line) {
        String prefix = "";
        String payload = line;
        if (line.startsWith("data:")) {
            prefix = "data:";
            payload = line.substring(5);
            if (payload.startsWith(" ")) {
                prefix = "data: ";
                payload = payload.substring(1);
            }
        } else if (line.startsWith("event:") || line.startsWith("id:") || line.startsWith(":") || line.isEmpty()) {
            return line;
        }
        String trimmed = payload.endsWith("\r") ? payload.substring(0, payload.length() - 1) : payload;
        String json = json(trimmed);
        if (json != null) {
            return prefix + json + payload.substring(trimmed.length());
        }
        return prefix + scrub(payload);
    }

    /** The JSON text masked value by value, or null when text is not JSON. */
    static String json(String text) {
        try {
            return JsonMask.of(text, Mask::value);
        } catch (IllegalArgumentException notJson) {
            return null;
        }
    }

    /**
     * One string value of JSON or of plain data, under the name key: an image or a sound sent inline as its
     * size, a value under one of {@link #KEEP} masked for email addresses alone, anything else scrubbed.
     */
    static String value(String key, String text) {
        String inline = inline(key, text);
        return inline != null ? inline : KEEP.contains(key) ? emails(text) : scrub(text);
    }

    private static final Pattern DATA_URL = Pattern.compile("^data:[\\w/+.-]+;base64,");
    private static final Pattern BASE64 = Pattern.compile("^[A-Za-z0-9+/=\\s]+$");

    /** An image or a sound sent inline, as its size: its bytes never leave the app, as js/capture/read.mjs reads them. */
    private static String inline(String key, String text) {
        if (text.length() <= 2048 || !(DATA_URL.matcher(text).find() || key.equals("data") && BASE64.matcher(text.substring(0, 2048)).matches())) {
            return null;
        }
        return "[inline " + Math.round(text.length() * 3 / 4.0 / 1024) + " KB]";
    }

    // The one pattern a value under a kept name (an id, a name) still goes through: either can be an
    // email address, and masking one leaves every other id as the evaluation needs it.
    private static final Pattern EMAIL = Pii.only("email");

    private static String emails(String text) {
        return text.length() < 7 ? text : EMAIL.matcher(text).replaceAll("[redacted:email]");
    }

    /** A value of plain data (see {@link Traits}) masked as {@link #value} masks a string. */
    static Object masked(Object value, String key) {
        if (value instanceof String s) {
            return value(key, s);
        }
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> out = new LinkedHashMap<>();
            map.forEach((name, item) -> out.put((String) name, masked(item, (String) name)));
            return out;
        }
        if (value instanceof List<?> list) {
            return list.stream().map(item -> masked(item, "")).toList();
        }
        return value;
    }
}
