package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Sink.Doc;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** CORTAD_MASK=health and Cortad.hide: test/fixtures/health.json is what every runtime must give. */
class HealthTest {
    private static Doc fixture() throws Exception {
        return new Doc(Json.parse(Files.readString(Path.of("..", "..", "test", "fixtures", "health.json"))));
    }

    private static List<String> words(Doc c) {
        return c.at("words").items().stream().map(Doc::text).toList();
    }

    @Test
    void everyTextOfTheFixtureIsMaskedAsJavaScriptMasksIt() throws Exception {
        Mask health = Mask.of(true, List.of());
        for (Doc c : fixture().at("texts").items()) {
            assertEquals(c.text("masked"), health.text(c.text("text")), c.text("text"));
        }
    }

    @Test
    void everyKeyOfTheFixtureNamesItsLabel() throws Exception {
        for (Doc c : fixture().at("keys").items()) {
            assertEquals(c.at("label").present() ? c.text("label") : null, Health.keyed(c.text("key")), c.text("key"));
        }
    }

    @Test
    void everyBodyOfTheFixtureIsMaskedAsJavaScriptMasksIt() throws Exception {
        Mask health = Mask.of(true, List.of());
        for (Doc c : fixture().at("bodies").items()) {
            String body = c.at("body").toString();
            assertEquals(c.at("masked").toString(), new Doc(Json.parse(health.json(body))).toString(), body);
        }
    }

    @Test
    void hiddenWordsAreMaskedAsTheFixtureSays() throws Exception {
        for (Doc c : fixture().at("hidden").items()) {
            Set<String> held = new LinkedHashSet<>();
            Hidden.add(held, words(c).toArray(String[]::new));
            assertEquals(c.text("masked"), Mask.of(false, held).text(c.text("text")), c.text("text"));
        }
    }

    @Test
    void underAKeyedKeyEverythingGoesWholeKeptNamesElsewhereStayAndHiddenWordsGoEverywhere() {
        String body = "{\"mask\":\"health\",\"messages\":[{\"role\":\"user\",\"name\":\"Jane\",\"content\":\"Hi, my name is Jane Doe. Is my refill ready?\"},"
                + "{\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"lookup_patient\",\"input\":{\"patient_name\":\"jane doe\","
                + "\"dob\":\"1950-03-14\",\"mrn\":12345678,\"address\":{\"type\":\"home\",\"street\":\"12 Main St\",\"city\":\"Springfield\",\"lines\":[\"Flat 2\",4,true]},"
                + "\"reason\":\"refill for Jane\"}}]}]}";
        String masked = Mask.of(true, List.of("Jane Doe")).json(body);
        assertEquals("{\"mask\":\"health\",\"messages\":[{\"role\":\"user\",\"name\":\"[redacted:hidden]\",\"content\":\"Hi, my name is [redacted:name]. Is my refill ready?\"},"
                + "{\"role\":\"assistant\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"lookup_patient\",\"input\":{\"patient_name\":\"[redacted:name]\","
                + "\"dob\":\"[redacted:date]\",\"mrn\":\"[redacted:mrn]\",\"address\":{\"type\":\"[redacted:address]\",\"street\":\"[redacted:address]\",\"city\":\"[redacted:address]\","
                + "\"lines\":[\"[redacted:address]\",\"[redacted:address]\",true]},\"reason\":\"refill for [redacted:hidden]\"}}]}]}", masked);
    }

    @Test
    void withHealthOffNamesStayAndNumbersAreLeftAsWritten() {
        assertEquals("{\"content\":\"my name is Jane Doe\",\"patient_name\":\"Jane\",\"mrn\":12345678}",
                Mask.PLAIN.json("{\"content\":\"my name is Jane Doe\",\"patient_name\":\"Jane\",\"mrn\":12345678}"));
    }

    @Test
    void traitsUnderAKeyThatNamesAPersonGoWholeAndHiddenWordsGoInTraitsToo() {
        Object traits = Traits.plain(Map.of("patient", Map.of("first", "Ana", "age", 40), "plan", "Ana's care"), 0);
        String written = Json.write(Mask.masked(Mask.of(true, List.of("Ana")), traits, ""));
        assertTrue(written.contains("\"patient\":{") && written.contains("\"first\":\"[redacted:name]\"") && written.contains("\"age\":\"[redacted:name]\""), written);
        assertTrue(written.contains("\"plan\":\"[redacted:hidden]'s care\""), written);
    }

    @Test
    void hideHoldsAtMostAHundredPhrasesEachCutToTwoHundredCharacters() {
        Set<String> held = new LinkedHashSet<>();
        Hidden.add(held, null, "  ", "  Ana　", "😀".repeat(300));
        assertEquals(List.of("Ana", "😀".repeat(200)), List.copyOf(held));
        for (int i = 0; i < 200; i++) {
            Hidden.add(held, "word" + i);
        }
        assertEquals(Hidden.MOST, held.size());
    }

    /** Each takes about 100 ms and four times the text four times as long; one that backtracked quadratically would take seconds. */
    @Test
    void hostileTextsAreMaskedInLinearTime() {
        int size = 64 << 10;
        List<String> hostile = List.of(
                "Dr." + " ".repeat(size),
                "Dr. ".repeat(size / 4),
                "my name is ".repeat(size / 11),
                "Hi ".repeat(size / 3),
                "Name:" + "\t".repeat(size),
                "www." + ".".repeat(size),
                "https://" + "a".repeat(size),
                "1 A ".repeat(size / 4),
                "1".repeat(size),
                "March ".repeat(size / 6),
                "\"first_name\": \"".repeat(size / 15),
                "\"zip\":\"\",".repeat(size / 9),
                "{\"zip\": " + "[\"".repeat(size / 2),
                "Fax" + " ".repeat(size) + "x",
                "fingerprint:" + "a".repeat(size),
                "a:".repeat(size / 2),
                "data:image/png;base64," + "A".repeat(size),
                "ZIP code ".repeat(size / 9),
                "MRN ".repeat(size / 4) + "1",
                "Aa".repeat(size / 2));
        Mask health = Mask.of(true, List.of("Jane Doe", "Ana"));
        for (String text : hostile) {
            long start = System.nanoTime();
            health.text(text);
            long took = System.nanoTime() - start;
            assertTrue(took < 2_000_000_000L,text.substring(0, 16) + " took " + took / 1_000_000 + " ms");
        }
    }

    @Test
    void aTurnWithHealthOnLeavesMarkedAndMaskedAndItsHiddenWordsNeverLeave() throws Exception {
        String said = "{\"model\":\"gpt-test\",\"messages\":[{\"role\":\"user\",\"content\":\"Hi, my name is Ana Ruiz, DOB 03/14/1950. Ruiz is my surname.\"}]}";
        for (String mask : new String[] {"health", " Helth ", ""}) {
            try (Sink sink = Sink.on(); Model model = new Model()) {
                Config.environment = Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", sink.url(), "CORTAD_MASK", mask)::get;
                PrintStream stderr = System.err;
                ByteArrayOutputStream warned = new ByteArrayOutputStream();
                System.setErr(new PrintStream(warned, true));
                try {
                    Turn[] held = new Turn[1];
                    Requests.serving(new Incoming(null, null, null, null, null, "/chat"), 200, turn -> {
                        held[0] = turn;
                        Cortad.hide("Ana Ruiz", "  ", null);
                        Requests.ask(Requests.client(), model.url(), said);
                    });
                    Cortad.hide(held[0], "claim");
                    Doc turn = sink.wait(1).get(0);
                    String sent = turn.at("calls").at(0).text("sent");
                    String got = turn.at("calls").at(0).text("got");
                    assertTrue(got.contains("Your claim is open."), "hide after the turn ended changes nothing: " + got);
                    assertFalse(turn.toString().contains("Ruiz"), turn.toString());
                    if (mask.isEmpty()) {
                        assertFalse(turn.at("mask").present(), turn.toString());
                        assertTrue(sent.contains("Hi, my name is [redacted:hidden], DOB 03/14/1950. [redacted:hidden] is my surname."), sent);
                        assertEquals("", warned.toString());
                    } else {
                        assertEquals("health", turn.text("mask"));
                        assertTrue(sent.contains("Hi, my name is [redacted:name], DOB [redacted:date]. [redacted:hidden] is my surname."), sent);
                        assertEquals(mask.equals("health") ? "" : "cortad: CORTAD_MASK is not \"health\"; health masking is on.",
                                warned.toString().strip());
                    }
                } finally {
                    System.setErr(stderr);
                }
            }
        }
    }
}
