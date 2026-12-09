package com.cortad;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import java.util.function.UnaryOperator;

/** Whether a response body, closed by the app before its end, had reached an end of its own. */
final class Ending {
    private static final List<String> ENDS = List.of(
            "[DONE]", "message_stop", "response.completed", "response.incomplete", "response.failed",
            "\"finishReason\"", "\"finish_reason\":\"", "\"done\":true", "stream-end", "message-end");

    private Ending() {}

    static boolean reached(byte[] got, String type) {
        String text = new String(got, StandardCharsets.UTF_8);
        if (type.contains("json") && !type.contains("ndjson") && isJson(text)) {
            return true;
        }
        String tail = text.substring(Math.max(0, text.length() - 2048));
        return ENDS.stream().anyMatch(tail::contains);
    }

    private static boolean isJson(String text) {
        try {
            JsonMask.of(text, Set.of(), UnaryOperator.identity());
            return true;
        } catch (IllegalArgumentException partial) {
            return false;
        }
    }
}
