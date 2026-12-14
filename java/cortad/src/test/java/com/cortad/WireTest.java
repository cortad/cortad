package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Sink.Doc;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class WireTest {
    private static final String LATIN = "lorem ipsum dolor sit amet ";
    private static final String CJK = "照会番号の確認をお願いします。";

    private Sink sink;

    @BeforeEach
    void start() throws Exception {
        sink = Sink.on();
    }

    @AfterEach
    void stop() {
        sink.close();
    }

    /** A model call outside any request whose response is about {@code bytes} long: a turn of its own. */
    private static void bigCall(String phrase, int bytes) {
        byte[] chunk = phrase.repeat(8192 / phrase.getBytes(StandardCharsets.UTF_8).length + 1).getBytes(StandardCharsets.UTF_8);
        Exchange call = Exchange.begin("POST", "api.openai.com", "/v1/chat/completions");
        call.sent(Requests.QUESTION.getBytes(StandardCharsets.UTF_8), 0, Requests.QUESTION.length());
        call.responded(200, "text/plain", "");
        for (int sent = 0; sent < bytes; sent += chunk.length) {
            call.received(chunk, 0, chunk.length);
        }
        call.ended();
    }

    private static boolean wireThreadAlive() {
        return Thread.getAllStackTraces().keySet().stream().anyMatch(t -> t.getName().equals("cortad-wire") && t.isAlive());
    }

    @Test
    void aFaultReadingOneTurnDropsThatTurnCountsItAndTheWireGoesOn() throws Exception {
        AtomicInteger read = new AtomicInteger();
        Wire.reader = (turn, release, key, health) -> {
            if (read.getAndIncrement() == 0) {
                throw new OutOfMemoryError("Java heap space");
            }
            return Encoder.raw(turn, release, key, health);
        };
        PrintStream stderr = System.err;
        ByteArrayOutputStream said = new ByteArrayOutputStream();
        System.setErr(new PrintStream(said, true));
        try {
            bigCall(LATIN, 1000);
            bigCall(LATIN, 1000);
            assertEquals(1, sink.wait(1).size());
            bigCall(LATIN, 1000);
            assertEquals(2, sink.wait(2).size());
        } finally {
            System.setErr(stderr);
        }
        assertTrue(wireThreadAlive());
        assertEquals(1, sink.batches().get(0).number("dropped"), sink.batches().toString());
        assertEquals(1, said.toString().split("could not read one turn", -1).length - 1, said.toString());
    }

    @Test
    void turnsWaitingToGoAreHeldAsOneBatchNotAsFifty() throws Exception {
        sink.answers.clear();
        sink.answers.add(503);
        int turns = 12;
        for (int i = 0; i < turns; i++) {
            bigCall(LATIN, 3 << 20);
        }
        long deadline = System.nanoTime() + Duration.ofSeconds(20).toNanos();
        while (sink.posts.get() == 0 && System.nanoTime() < deadline) {
            Thread.sleep(20);
        }
        long held = Config.wire().readyBytes();
        assertTrue(held > 0 && held <= Wire.BATCH_BYTES + (4 << 20), "the wire holds " + held + " bytes encoded");
        assertTrue(Buffer.held() >= (long) (turns - 4) * (3 << 20), "the rest wait as the bytes they arrived as");
    }

    @Test
    void aBatchIsSizedInBytesNotCharacters() throws Exception {
        for (int i = 0; i < 6; i++) {
            bigCall(CJK, 3_400_000);
        }
        assertEquals(6, sink.wait(6).size());
        assertTrue(sink.batches().size() >= 3, "six turns of 3.4 MB went in " + sink.batches().size() + " deliveries");
        for (int size : sink.sizes) {
            assertTrue(size <= Decode.MOST_INFLATED, size + " bytes unpacked in one delivery");
        }
    }

    @Test
    void aRefusalIsRetriedAfterOneTwoFourAndEightUnits() throws Exception {
        Wire.backoffMillis = 100;
        sink.answers.clear();
        sink.answers.addAll(List.of(503, 503, 503, 503, 503, 202));
        bigCall(LATIN, 1000);
        long deadline = System.nanoTime() + Duration.ofSeconds(20).toNanos();
        while (sink.posts.get() < 5 && System.nanoTime() < deadline) {
            Thread.sleep(20);
        }
        assertEquals(5, sink.posts.get());
        List<Long> at = sink.postTimes;
        for (int i = 1; i < 5; i++) {
            long wait = at.get(i) - at.get(i - 1);
            assertTrue(wait >= (100L << (i - 1)) - 10, "attempt " + (i + 1) + " came " + wait + " ms after the one before");
        }
        assertTrue(at.get(4) - at.get(0) < 2200, "the five attempts took " + (at.get(4) - at.get(0)) + " ms");
        bigCall(LATIN, 1000);
        Doc next = sink.wait(1).get(0);
        assertEquals(1, sink.batches().get(0).number("dropped"), next.toString());
    }
}
