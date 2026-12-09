package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Sink.Doc;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** What a stranger can put in a request must cost the app nothing and never stop Cortad watching. */
class HostileInputTest {
    private static final List<String> EXPONENTS = List.of(
            "1e99999999999", "1e999999999", "1e300000000", "-1E+400000000", "0.1e-999999999", "123456789012345678901234567890e190");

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

    private static Incoming with(String authorization, String cookie) {
        return new Incoming(null, authorization, cookie, null, null, "/chat");
    }

    private static Infer.Reading read(String body) {
        return Infer.read(with(null, null), body.getBytes(StandardCharsets.UTF_8));
    }

    private static String token(String claims) {
        Base64.Encoder url = Base64.getUrlEncoder().withoutPadding();
        return url.encodeToString("{\"alg\":\"none\"}".getBytes(StandardCharsets.UTF_8)) + "."
                + url.encodeToString(claims.getBytes(StandardCharsets.UTF_8)) + ".c2ln";
    }

    @Test
    void aNumberThatAsksForAStringOfAnyLengthNamesNobodyAndCostsNothing() {
        for (String exponent : EXPONENTS) {
            long start = System.nanoTime();
            assertEquals("", read("{\"userId\":" + exponent + "}").person().id(), exponent);
            assertEquals("", read("{\"conversationId\":" + exponent + "}").conversation().id(), exponent);
            assertTrue(System.nanoTime() - start < 500_000_000L, exponent);
        }
    }

    @Test
    void aTokenOrASessionWhoseSubjectIsSuchANumberNamesNobody() {
        for (String exponent : EXPONENTS) {
            String jwt = token("{\"sub\":" + exponent + "}");
            assertEquals("", Infer.read(with("Bearer " + jwt, null), null).person().id(), exponent);
            assertEquals("session", Infer.read(with(null, "session=" + jwt), null).person().source(), exponent);
        }
    }

    @Test
    void ordinaryNumbersAreStillIds() {
        assertEquals("1000", read("{\"userId\":1e3}").person().id());
        assertEquals("42", read("{\"user_id\":42}").person().id());
        assertEquals("12345678901234567890", read("{\"userId\":12345678901234567890}").person().id());
        assertEquals("0.5", read("{\"userId\":0.50}").person().id());
        assertEquals("7", Infer.read(with("Bearer " + token("{\"sub\":7}"), null), null).person().id());
    }

    @Test
    void aRequestThatCarriesOneIsServedAndTheNextOneIsStillWatched() throws Exception {
        Incoming hostile = new Incoming(null, "Bearer " + token("{\"sub\":1e999999999}"), null, null, null, "/chat");
        for (int i = 0; i < 2; i++) {
            Requests.serving(hostile, 200, turn -> {
                assertNotNull(turn);
                Requests.ask(Requests.client(), model.url(), Requests.QUESTION);
            });
        }
        List<Doc> turns = sink.wait(2);
        assertEquals(2, turns.size());
        for (Doc turn : turns) {
            assertEquals(null, turn.text("user"), turn.toString());
        }
        assertNotNull(Turn.open());
    }
}
