package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** A body the app closed before reading to its end: cut short unless it held an end of its own, decided off the app's thread. */
class ClosedBodyTest {
    private Sink sink;

    @BeforeEach
    void start() throws Exception {
        sink = Sink.on();
    }

    @AfterEach
    void stop() {
        sink.close();
    }

    private static Exchange call(int status, String type, String got) {
        Exchange call = Exchange.begin("POST", "api.openai.com", "/v1/chat/completions");
        byte[] bytes = got.getBytes(StandardCharsets.UTF_8);
        call.responded(status, type, "");
        call.received(bytes, 0, bytes.length);
        return call;
    }

    @Test
    void aCompleteJsonBodyClosedEarlyIsNotCutAndATruncatedOneIs() throws Exception {
        call(200, "application/json", Model.ANSWER).closed();
        call(200, "application/json", Model.ANSWER.substring(0, 60)).closed();
        call(503, "application/json", "{\"error\":").closed();
        var turns = sink.wait(3);
        assertFalse(turns.get(0).at("calls").at(0).at("error").present(), turns.get(0).toString());
        assertEquals("AbortError", turns.get(1).at("calls").at(0).at("error").text("name"), turns.get(1).toString());
        assertFalse(turns.get(2).at("calls").at(0).at("error").present(), "an error status is the provider's own answer");
    }

    @Test
    void closingALargeBodyEarlyCostsTheAppsThreadNothingToRead() {
        String json = "{\"data\":[" + "1,".repeat(2 << 20) + "1]}";
        long fastest = Long.MAX_VALUE;
        for (int i = 0; i < 3; i++) {
            Exchange call = call(200, "application/json", json);
            long start = System.nanoTime();
            call.closed();
            fastest = Math.min(fastest, System.nanoTime() - start);
        }
        assertTrue(fastest < 10_000_000L, "closed() took " + fastest / 1000 + " us on the app's thread");
    }
}
