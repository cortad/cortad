package com.cortad;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;

/**
 * Reads a finished turn into what crosses the wire: bodies decoded and masked, paths masked, the person
 * as the digest every Cortad runtime makes of them. A field that is empty is left out. A call whose body
 * no model API reads goes as a step, its body never leaving.
 */
final class Encoder {
    private Encoder() {}

    /** The turn as one raw turn of the wire, JSON; empty for a turn none of whose calls was a model call. */
    static String raw(Turn turn, String release) {
        Turn.Sealed t = turn.seal();
        List<Call.Sealed> calls = new ArrayList<>();
        List<Step> steps = new ArrayList<>(t.steps());
        for (Call.Sealed c : t.calls().stream().map(Call::seal).toList()) {
            if (c.sent().length == 0 || ModelPath.isModelBody(c.path(), c.sent())) {
                calls.add(c);
            } else {
                steps.add(new Step("POST", c.host(), c.path(), c.status(), c.start(), c.end()));
            }
        }
        if (calls.isEmpty()) {
            return "";
        }
        StringBuilder out = new StringBuilder(1024).append("{\"id\":");
        Json.quote(out, t.id());
        text(out, "conversation", t.conversation());
        text(out, "conversation_source", t.conversation().isEmpty() ? "" : t.conversationSource());
        Map<String, Object> traits = null;
        if (!t.user().isEmpty()) {
            text(out, "user", digest(t.user()));
            text(out, "user_source", t.userSource());
            traits = Traits.of(t.user());
        }
        out.append(",\"start\":").append(t.start());
        number(out, "end", t.end());
        number(out, "status", t.status());
        if (t.aborted()) {
            out.append(",\"aborted\":true");
        }
        problem(out, t.failure());
        text(out, "visit", t.visit());
        text(out, "release", release);
        if (traits != null) {
            out.append(",\"properties\":").append(Json.write(Mask.masked(traits, "")));
        }
        if (t.delivered().length > 0) {
            out.append(",\"delivered\":{\"type\":");
            Json.quote(out, t.deliveredType());
            out.append(",\"text\":");
            Json.quote(out, Mask.body(t.delivered(), t.deliveredType()));
            out.append('}');
        }
        out.append(",\"calls\":[");
        for (int i = 0; i < calls.size(); i++) {
            out.append(i == 0 ? "" : ",");
            call(out, calls.get(i));
        }
        out.append(']');
        steps(out, steps);
        return out.append('}').toString();
    }

    private static void call(StringBuilder out, Call.Sealed c) {
        out.append("{\"host\":");
        Json.quote(out, c.host());
        out.append(",\"path\":");
        Json.quote(out, Mask.scrub(c.path()));
        out.append(",\"status\":").append(c.status());
        text(out, "type", c.type());
        out.append(",\"sent\":");
        Json.quote(out, Mask.body(c.sent(), "application/json"));
        byte[] got = Decode.body(c.got(), c.encoding());
        out.append(",\"got\":");
        Json.quote(out, Mask.body(got, c.type()));
        out.append(",\"start\":").append(c.start());
        number(out, "first", c.first());
        number(out, "end", c.end());
        problem(out, failure(c, got));
        out.append('}');
    }

    /** A body the app closed before its end is cut short unless what came holds an end of its own. */
    private static Problem failure(Call.Sealed c, byte[] got) {
        boolean cut = c.failure() == null && c.closedEarly() && c.status() < 400 && !Ending.reached(got, c.type());
        return cut ? new Problem("AbortError", "the response was closed before its end") : c.failure();
    }

    private static void steps(StringBuilder out, List<Step> steps) {
        if (steps.isEmpty()) {
            return;
        }
        out.append(",\"steps\":[");
        for (int i = 0; i < steps.size(); i++) {
            Step s = steps.get(i);
            out.append(i == 0 ? "" : ",").append("{\"kind\":\"http\",\"method\":");
            Json.quote(out, s.method());
            out.append(",\"host\":");
            Json.quote(out, s.host());
            out.append(",\"path\":");
            Json.quote(out, Mask.scrub(s.path()));
            out.append(",\"status\":").append(s.status()).append(",\"start\":").append(s.start());
            number(out, "end", s.end());
            out.append('}');
        }
        out.append(']');
    }

    /** What failed is masked like everything else: an error message can carry a key or an address. */
    private static void problem(StringBuilder out, Problem p) {
        if (p == null) {
            return;
        }
        out.append(",\"error\":{\"name\":");
        Json.quote(out, p.name());
        out.append(",\"message\":");
        Json.quote(out, Mask.scrub(p.message()));
        if (p.status() != 0) {
            out.append(",\"status\":").append(p.status());
        }
        out.append('}');
    }

    private static String digest(String user) {
        return HexFormat.of().formatHex(Signing.sha256(("cortad:user:" + user).getBytes(StandardCharsets.UTF_8)));
    }

    private static void text(StringBuilder out, String name, String value) {
        if (!value.isEmpty()) {
            out.append(",\"").append(name).append("\":");
            Json.quote(out, value);
        }
    }

    private static void number(StringBuilder out, String name, long value) {
        if (value != 0) {
            out.append(",\"").append(name).append("\":").append(value);
        }
    }
}
