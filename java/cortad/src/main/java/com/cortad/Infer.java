package com.cortad;

import java.math.BigDecimal;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Who is talking and in which conversation, read when the request ends from what it already carries,
 * as the npm package reads it (js/infer.mjs). The body was kept only for this and is never sent.
 */
final class Infer {
    record Who(String id, String source) {
        static final Who NOBODY = new Who("", "");
    }

    private static final int MOST_ID = 200;
    private static final List<String> CONVERSATION_KEYS = List.of(
            "conversationId", "conversation_id", "sessionId", "session_id", "chatId", "chat_id",
            "threadId", "thread_id", "convoId", "convo_id");
    private static final Pattern IN_PATH = Pattern.compile(
            "/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|$)");
    private static final Pattern SESSIONS = Pattern.compile(
            "(?:^|;\\s*)(__session|__Secure-authjs\\.session-token|authjs\\.session-token|__Secure-next-auth\\.session-token|next-auth\\.session-token|sb-access-token|connect\\.sid|sessionid|session|sid)=([^;]{8,})");
    private static final Pattern VISIT = Pattern.compile("^[0-9a-f-]{8,64}$");
    private static final Pattern VISIT_COOKIE = Pattern.compile("(?:^|;\\s*)cortad_visit=([^;]*)");

    private Infer() {}

    record Reading(Who person, Who conversation, String visit) {}

    /** Reads a request; the body is the JSON the app read, if any. */
    static Reading read(Incoming in, byte[] body) {
        Map<String, Object> json = jsonObject(body);
        return new Reading(person(in, json), conversation(in, json), visit(in));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> jsonObject(byte[] body) {
        if (body == null || body.length == 0) {
            return Map.of();
        }
        try {
            return Json.parse(new String(body, StandardCharsets.UTF_8)) instanceof Map<?, ?> m
                    ? (Map<String, Object>) m
                    : Map.of();
        } catch (IllegalArgumentException notJson) {
            return Map.of();
        }
    }

    private static String visit(Incoming in) {
        if (in.visit() != null && VISIT.matcher(in.visit()).matches()) {
            return in.visit();
        }
        if (in.cookie() != null) {
            Matcher m = VISIT_COOKIE.matcher(in.cookie());
            if (m.find() && VISIT.matcher(m.group(1)).matches()) {
                return m.group(1);
            }
        }
        return "";
    }

    private static Who person(Incoming in, Map<String, Object> body) {
        if (idOk(in.user())) {
            return new Who(in.user(), "header");
        }
        String fromBody = firstId(body.get("userId"), body.get("user_id"), stringOnly(body.get("user")));
        if (!fromBody.isEmpty()) {
            return new Who(fromBody, "body");
        }
        String subject = tokenSubject(in.authorization());
        if (!subject.isEmpty()) {
            return new Who(subject, "token");
        }
        Matcher m = in.cookie() == null ? null : SESSIONS.matcher(in.cookie());
        if (m == null || !m.find() || m.group(2).length() > 4096) {
            return Who.NOBODY;
        }
        String value = unescape(m.group(2));
        String sub = tokenSubject("Bearer " + value);
        return sub.isEmpty() ? new Who(m.group(1) + ":" + value, "session") : new Who(sub, "token");
    }

    private static Who conversation(Incoming in, Map<String, Object> body) {
        for (String key : CONVERSATION_KEYS) {
            String id = firstId(body.get(key));
            if (!id.isEmpty()) {
                return new Who(id, "request");
            }
        }
        if (body.get("messages") instanceof List<?>) {
            String id = firstId(body.get("id"));
            if (!id.isEmpty()) {
                return new Who(id, "request");
            }
        }
        Map<String, String> query = query(in.query());
        for (String key : CONVERSATION_KEYS) {
            if (idOk(query.get(key))) {
                return new Who(query.get(key), "request");
            }
        }
        Matcher m = in.path() == null ? null : IN_PATH.matcher(in.path());
        return m != null && m.find() ? new Who(m.group(1), "request") : Who.NOBODY;
    }

    private static Map<String, String> query(String raw) {
        Map<String, String> out = new HashMap<>();
        if (raw == null || raw.isEmpty()) {
            return out;
        }
        for (String pair : raw.split("&")) {
            int eq = pair.indexOf('=');
            String key = unescape(eq < 0 ? pair : pair.substring(0, eq));
            out.putIfAbsent(key, eq < 0 ? "" : unescape(pair.substring(eq + 1)));
        }
        return out;
    }

    private static String unescape(String s) {
        try {
            return URLDecoder.decode(s, StandardCharsets.UTF_8);
        } catch (IllegalArgumentException malformed) {
            return s;
        }
    }

    /** The subject of a bearer JSON Web Token, read without verifying it: it names a person for grouping only. */
    static String tokenSubject(String header) {
        if (header == null || header.length() > 8192 || header.length() < 8 || !header.regionMatches(true, 0, "bearer ", 0, 7)) {
            return "";
        }
        String[] parts = header.substring(7).strip().split("\\.", -1);
        if (parts.length != 3) {
            return "";
        }
        try {
            byte[] raw = Base64.getUrlDecoder().decode(parts[1].replaceAll("=+$", ""));
            if (Json.parse(new String(raw, StandardCharsets.UTF_8)) instanceof Map<?, ?> claims) {
                return firstId(claims.get("sub"), claims.get("user_id"), claims.get("uid"), claims.get("id"));
            }
        } catch (IllegalArgumentException notAToken) {
            return "";
        }
        return "";
    }

    private static String firstId(Object... values) {
        for (Object v : values) {
            if (v instanceof String s && idOk(s)) {
                return s;
            }
            if (v instanceof Json.Raw raw && isNumber(raw.text())) {
                return plain(raw.text());
            }
        }
        return "";
    }

    private static boolean isNumber(String text) {
        return !text.equals("true") && !text.equals("false") && !text.equals("null");
    }

    /**
     * A number written out in full, or nothing when it would not be an id: an exponent can ask for
     * a string of any length, and a hostile request chooses it.
     */
    private static String plain(String number) {
        if (number.length() > MOST_ID) {
            return "";
        }
        BigDecimal value;
        try {
            value = new BigDecimal(number).stripTrailingZeros();
        } catch (NumberFormatException exponentTooLarge) {
            return "";
        }
        boolean fits = value.scale() <= MOST_ID && value.precision() - value.scale() <= MOST_ID;
        return fits ? value.toPlainString() : "";
    }

    private static Object stringOnly(Object v) {
        return v instanceof String ? v : null;
    }

    private static boolean idOk(String s) {
        return s != null && !s.isEmpty() && s.length() <= MOST_ID;
    }
}
