package com.cortad;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Which outbound requests are model calls: a POST whose path ends as a model API's does, decided as
 * the npm package decides (js/capture/match.mjs), so a compatible, proxied or self-hosted endpoint is
 * seen without a list. test/fixtures/paths.json holds the cases every runtime is tested on.
 */
final class ModelPath {
    private static final List<String> ENDINGS = List.of(
            "/completions", "/responses", "/messages", ":generateContent", ":streamGenerateContent",
            ":rawPredict", ":streamRawPredict", "/api/chat", "/api/generate", "/v2/chat", "/v1/chat",
            "/generate", "/generate_stream");
    private static final Pattern BEDROCK =
            Pattern.compile("/model/[^/]+/(?:converse|converse-stream|invoke|invoke-with-response-stream)$");
    private static final Pattern HUGGING_FACE = Pattern.compile("(?:^|\\.)api-inference\\.huggingface\\.co$");

    private ModelPath() {}

    static boolean isModel(String method, String path, String host) {
        return "POST".equalsIgnoreCase(method) && isModel(path, host);
    }

    static boolean isModel(String path, String host) {
        for (String ending : ENDINGS) {
            if (path.endsWith(ending)) {
                return true;
            }
        }
        if (path.contains("/model/") && BEDROCK.matcher(path).find()) {
            return true;
        }
        return path.startsWith("/models/") && HUGGING_FACE.matcher(withoutPort(host)).find();
    }

    /**
     * A request body a model API reads, as Cortad's reader decides (js/capture/read.mjs): a JSON object
     * with what a provider is asked, and on a path ending /messages, Anthropic's messages and max_tokens,
     * which no chat or mail API's message has. test/fixtures/bodies.json holds the cases.
     */
    static boolean isModelBody(String path, byte[] body) {
        Object parsed;
        try {
            parsed = Json.parse(new String(body, StandardCharsets.UTF_8));
        } catch (IllegalArgumentException notJson) {
            return false;
        }
        if (!(parsed instanceof Map<?, ?> v)) {
            return false;
        }
        boolean messages = v.get("messages") instanceof List<?>;
        if (path.endsWith("/messages")) {
            return messages && v.get("max_tokens") instanceof Json.Raw n && !n.text().isEmpty()
                    && (Character.isDigit(n.text().charAt(0)) || n.text().charAt(0) == '-');
        }
        return messages || v.get("contents") instanceof List<?>
                || v.get("input") instanceof String || v.get("input") instanceof List<?>
                || v.get("prompt") instanceof String || v.get("prompt") instanceof List<?>
                || v.get("inputs") instanceof String || v.get("inputText") instanceof String || v.get("message") instanceof String;
    }

    private static String withoutPort(String host) {
        int colon = host.lastIndexOf(':');
        return colon >= 0 && host.indexOf(']', colon) < 0 ? host.substring(0, colon) : host;
    }
}
