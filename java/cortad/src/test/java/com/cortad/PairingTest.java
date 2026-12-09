package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Sink.Doc;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Many requests at once: each turn holds its own person, conversation, question and step, and nothing is left held. */
class PairingTest {
    private static final int REQUESTS = 600;

    private Sink sink;
    private Model model;

    @BeforeEach
    void start() throws Exception {
        sink = Sink.on();
        model = new Model();
    }

    @AfterEach
    void stop() {
        model.close();
        sink.close();
    }

    private static String digest(String user) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(("cortad:user:" + user).getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    void everyTurnKeepsItsOwnPersonConversationQuestionAndStep() throws Exception {
        HttpClient client = Requests.client();
        ExecutorService pool = Executors.newFixedThreadPool(48);
        for (int i = 0; i < REQUESTS; i++) {
            int n = i;
            pool.submit(() -> {
                Incoming incoming = new Incoming("person-" + n, null, null, null, "conversationId=conv-" + n, "/chat");
                Requests.serving(incoming, 200, turn -> {
                    client.send(HttpRequest.newBuilder(URI.create(model.url() + "/lookup/" + n)).build(), BodyHandlers.discarding());
                    Requests.ask(client, model.url(), Requests.QUESTION.replace("Is my claim open?", "question-" + n));
                });
                return null;
            });
        }
        pool.shutdown();
        assertTrue(pool.awaitTermination(60, TimeUnit.SECONDS));
        List<Doc> turns = sink.wait(REQUESTS);
        assertEquals(REQUESTS, turns.size());
        int wrong = 0;
        for (Doc turn : turns) {
            String question = turn.at("calls").at(0).text("sent");
            int n = Integer.parseInt(question.substring(question.indexOf("question-") + 9, question.indexOf("\"}", question.indexOf("question-"))));
            boolean paired = digest("person-" + n).equals(turn.text("user"))
                    && ("conv-" + n).equals(turn.text("conversation"))
                    && ("/lookup/" + n).equals(turn.at("steps").at(0).text("path"))
                    && turn.at("calls").items().size() == 1;
            wrong += paired ? 0 : 1;
        }
        assertEquals(0, wrong);
        assertEquals(0, Buffer.held());
    }
}
