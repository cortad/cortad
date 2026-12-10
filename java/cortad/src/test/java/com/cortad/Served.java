package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Sink.Doc;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.time.Duration;
import java.util.List;

/**
 * Asks an app that has started a question as the person "person-1" in conversation "conv-java-1", and
 * checks the turn Cortad's API will read from what the app served.
 */
public final class Served {
    public static final String ASKED = "Is my claim open?";
    public static final String ANSWER = "Your claim is open.";

    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private Served() {}

    /** The turn the app's answer to one request produced, once it has arrived. */
    public static List<Doc> ask(int port, String path) throws IOException, InterruptedException {
        return ask(port, path, 1);
    }

    /** The turns the app's answer to one request produced, once all of them have arrived. */
    public static List<Doc> ask(int port, String path, int expected) throws IOException, InterruptedException {
        int before = Node.turns().size();
        HttpRequest request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
                .header("Content-Type", "application/json")
                .header("X-User-Id", "person-1")
                .POST(BodyPublishers.ofString("{\"conversationId\":\"conv-java-1\"}"))
                .build();
        var response = HTTP.send(request, BodyHandlers.ofString());
        assertEquals(200, response.statusCode(), response.body());
        assertEquals(ANSWER, response.body());
        long deadline = System.nanoTime() + Duration.ofSeconds(15).toNanos();
        while (System.nanoTime() < deadline) {
            Cortad.flush(Duration.ofSeconds(1));
            if (Node.turns().size() - before >= expected) {
                Thread.sleep(100);
                return Node.turns().subList(before, Node.turns().size());
            }
            Thread.sleep(20);
        }
        throw new AssertionError("no turn arrived from " + path);
    }

    /** One turn with both calls, the model, what the person asked, the answer, the person and the conversation. */
    public static void read(List<Doc> turns, String model) {
        assertEquals(1, turns.size(), turns.toString());
        Doc turn = turns.get(0);
        assertEquals(2, turn.at("calls").items().size(), turn.toString());
        for (Doc call : turn.at("calls").items()) {
            assertEquals(model, call.text("model"), call.toString());
            assertTrue(call.at("output").toString().contains("Your claim"), call.toString());
            assertFalse(call.at("error").present(), call.toString());
        }
        assertEquals(ASKED, turn.text("input"), turn.toString());
        assertEquals(ANSWER, turn.text("output"), turn.toString());
        assertEquals(Sink.digest("conversation", "conv-java-1"), turn.text("conversation"), turn.toString());
        assertTrue(turn.at("user").present() && !turn.text("user").isEmpty(), turn.toString());
    }

    /**
     * A call the SDK starts on a thread of its own (the common pool) cannot join the request that made
     * it: it arrives as a turn of its own, complete, without the person. {@code joined} calls made on
     * the request's thread are in the request's turn.
     */
    public static void readApart(List<Doc> turns, String model, int joined) {
        assertEquals(2, turns.size(), turns.toString());
        int people = 0;
        for (Doc turn : turns) {
            assertEquals(1, turn.at("calls").items().size(), turn.toString());
            Doc call = turn.at("calls").at(0);
            assertEquals(model, call.text("model"), call.toString());
            assertTrue(call.at("output").toString().contains("Your claim"), call.toString());
            assertEquals(ASKED, turn.text("input"), turn.toString());
            if (turn.at("user").present() && !turn.text("user").isEmpty()) {
                people++;
                assertEquals(Sink.digest("conversation", "conv-java-1"), turn.text("conversation"), turn.toString());
                assertEquals(ANSWER, turn.text("output"), turn.toString());
            }
        }
        assertEquals(joined, people, turns.toString());
    }
}
