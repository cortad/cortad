package com.cortad;

import com.cortad.Sink.Doc;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The stand-in server the other runtimes' tests use (test/serve.mjs): it answers as OpenAI, Anthropic
 * and Google do, receives Cortad's deliveries as the API does and reads each raw turn with the npm
 * package's own reader. Started once per process, and Cortad is pointed at it: Java cannot set the
 * environment variables Cortad reads, so the tests swap the source it reads them from.
 */
public final class Node {
    public static final String KEY = Sink.KEY;
    public static final String ORIGIN = start();

    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Node() {}

    private static String start() {
        try {
            Process node = new ProcessBuilder("node", Path.of("..", "..", "test", "serve.mjs").toString())
                    .redirectError(ProcessBuilder.Redirect.INHERIT).start();
            Runtime.getRuntime().addShutdownHook(new Thread(node::destroyForcibly));
            String origin = new BufferedReader(new InputStreamReader(node.getInputStream(), StandardCharsets.UTF_8)).readLine().strip();
            Config.reset();
            Wire.idleMillis = 5;
            Config.environment = Map.of("CORTAD_API_KEY", KEY, "CORTAD_URL", origin, "CORTAD_USER_HEADER", "X-User-Id")::get;
            return origin;
        } catch (IOException e) {
            throw new IllegalStateException("node test/serve.mjs would not start", e);
        }
    }

    /** Every turn this runtime has delivered, as the API reads them. */
    public static List<Doc> turns() throws IOException, InterruptedException {
        String body = HTTP.send(HttpRequest.newBuilder(URI.create(ORIGIN + "/__batches")).build(), BodyHandlers.ofString()).body();
        List<Doc> turns = new ArrayList<>();
        for (Doc batch : new Doc(Json.parse(body)).items()) {
            if (batch.at("body").text("sdk").startsWith("cortad-java/")) {
                turns.addAll(batch.at("body").at("turns").items());
            }
        }
        return turns;
    }
}
