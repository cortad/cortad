package com.cortad;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;

/** The few requests every test makes. */
public final class Requests {
    public static final String QUESTION = "{\"model\":\"gpt-test\",\"messages\":[{\"role\":\"system\",\"content\":\"You answer claims.\"},{\"role\":\"user\",\"content\":\"Is my claim open?\"}]}";
    public static final String STREAMED = "{\"model\":\"gpt-test\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"Is my claim open?\"}]}";

    private Requests() {}

    public static HttpClient client() {
        return Cortad.watch(HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build());
    }

    public static HttpRequest chat(String base, String body) {
        return HttpRequest.newBuilder(URI.create(base + "/v1/chat/completions"))
                .header("Content-Type", "application/json")
                .POST(BodyPublishers.ofString(body))
                .build();
    }

    public static String ask(HttpClient client, String base, String body) throws IOException, InterruptedException {
        return client.send(chat(base, body), BodyHandlers.ofString()).body();
    }

    /** A request made while serving one: the turn is the thread's until the request ends. */
    public static void serving(Incoming incoming, int status, Body body) throws Exception {
        Turn turn = Turn.open();
        if (turn == null) {
            body.run(null);
            return;
        }
        Turn.Scope scope = turn.enter();
        try {
            body.run(turn);
        } finally {
            scope.close();
        }
        turn.finish(incoming, status, null);
    }

    @FunctionalInterface
    public interface Body {
        void run(Turn turn) throws Exception;
    }
}
