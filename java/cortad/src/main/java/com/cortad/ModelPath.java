package com.cortad;

import java.util.List;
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

    private static String withoutPort(String host) {
        int colon = host.lastIndexOf(':');
        return colon >= 0 && host.indexOf(']', colon) < 0 ? host.substring(0, colon) : host;
    }
}
