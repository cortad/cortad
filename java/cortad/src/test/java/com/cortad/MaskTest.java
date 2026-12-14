package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.jupiter.api.Test;

class MaskTest {
    @Test
    void anEmailUnderAKeptNameIsMaskedAndEveryOtherIdStays() {
        String body = Mask.PLAIN.json("{\"id\":\"chat:ana@example.com\",\"messages\":[{\"role\":\"user\",\"name\":\"ana@example.com\",\"content\":\"hi\"},"
                + "{\"role\":\"tool\",\"tool_call_id\":\"call_0123456789abcdefghijklmnopqrstuv\",\"name\":\"lookup\",\"content\":\"ok\"}]}");
        for (String kept : new String[] {"\"id\":\"chat:[redacted:email]\"", "\"name\":\"[redacted:email]\"", "\"name\":\"lookup\"",
                "\"tool_call_id\":\"call_0123456789abcdefghijklmnopqrstuv\""}) {
            assertTrue(body.contains(kept), body);
        }
    }

    @Test
    void anImageOrASoundSentInlineLeavesAsItsSize() {
        String image = "iVBORw0KGgo".repeat(400);
        String body = Mask.PLAIN.json("{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"image_url\",\"image_url\":{\"url\":\"data:image/png;base64," + image + "\"}}]}],"
                + "\"contents\":[{\"parts\":[{\"inlineData\":{\"mimeType\":\"audio/wav\",\"data\":\"" + image + "\"}}]}],\"note\":{\"data\":\"" + image + "\"}}");
        assertTrue(!body.contains("iVBORw0KGgo"), body);
        assertEquals(3, body.split("\"\\[inline 3 KB]\"", -1).length - 1, body);
    }

    @Test
    void idsLeaveAsTheDigestsEveryRuntimeMakes() throws Exception {
        Sink.Doc fixture = new Sink.Doc(Json.parse(java.nio.file.Files.readString(java.nio.file.Path.of("..", "..", "test", "fixtures", "ids.json"))));
        for (Sink.Doc id : fixture.at("ids").items()) {
            assertEquals(id.text("digest"), Signing.digest(fixture.text("key"), id.text("kind"), id.text("id")), id.text("id"));
        }
    }

    @Test
    void secretsAndPersonalIdentifiersAreMaskedAndOrderNumbersAreNot() {
        Map<String, String> cases = Map.of(
                "mail ana@example.com now", "mail [redacted:email] now",
                "card 4111 1111 1111 1111 ok", "card [redacted:card] ok",
                "order 1234 5678 9012 3456 ok", "order 1234 5678 9012 3456 ok",
                "key sk-proj-abcdefghijklmnop1234", "key [redacted:apikey]",
                "Authorization: Bearer abc.def.ghijk", "Authorization: [redacted:auth]",
                "ssn 123-45-6789", "ssn [redacted:ssn]",
                "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY----- after", "[redacted:key] after",
                "call +1 (555) 010-9999 today", "call [redacted:phone] today",
                "from 10.0.0.12 only", "from [redacted:ip] only");
        cases.forEach((in, want) -> assertEquals(want, Mask.scrub(in), in));
    }

    @Test
    void aDecimalsFractionIsNoPhoneNumberAndALocalNumberStillIs() {
        assertEquals("p=0.0123456789", Mask.scrub("p=0.0123456789"));
        assertEquals("confidence 0.0123456789", Mask.scrub("confidence 0.0123456789"));
        assertEquals("call [redacted:phone] now", Mask.scrub("call 0792004566 now"));
        assertEquals("Tel.[redacted:phone]", Mask.scrub("Tel.0792004566"));
        assertEquals("Tel.[redacted:phone]", Mask.scrub("Tel.020 7946 0958"));
    }

    @Test
    void aDateAndItsTimeAreNoPhoneNumber() {
        assertEquals("05-11-2026 09:15", Mask.scrub("05-11-2026 09:15"));
        assertEquals("on 01-02-2024 10:30 the call", Mask.scrub("on 01-02-2024 10:30 the call"));
        assertEquals("call [redacted:phone] now", Mask.scrub("call 0792004566 now"));
        assertEquals("[redacted:phone]", Mask.scrub("06-12-34-56-78"));
        assertEquals("[redacted:phone]", Mask.scrub("090-1234-5678"));
        assertEquals("call [redacted:phone] now", Mask.scrub("call 07-92-004566 now"));
    }

    @Test
    void aNumberJoinedToADateOrAnotherNumberIsStillMasked() {
        assertEquals("05-11-2026 [redacted:phone]", Mask.scrub("05-11-2026 0792004566"));
        assertEquals("order 12345 [redacted:phone]", Mask.scrub("order 12345 0792004566"));
        assertEquals("order 1234 5678 9012 3456 ok", Mask.scrub("order 1234 5678 9012 3456 ok"));
    }

    @Test
    void aNumberAtTheStartOfOrInsideACardCandidateThatFailsLuhnIsFound() {
        assertEquals("[redacted:phone] 1234", Mask.scrub("415-555-0100 1234"));
        assertEquals("[redacted:phone] 12345", Mask.scrub("0792004566 12345"));
        assertEquals("[redacted:phone] 12", Mask.scrub("020 7946 0958 12"));
        assertEquals("order 12345 [redacted:ssn]", Mask.scrub("order 12345 123-45-6789"));
        assertEquals("ref 123456789 [redacted:phone]", Mask.scrub("ref 123456789 020 7946 0958"));
        assertEquals("account 1234567890 [redacted:phone]", Mask.scrub("account 1234567890 07 92 00 45 66"));
    }

    @Test
    void spansThatOverlapAreMaskedAsOneUnderTheFirstLabel() {
        // The phone from 05 overlaps the one from 07.
        assertEquals("on [redacted:phone]", Mask.scrub("on 05-12-2026 07 92 00 45 66"));
        // The phone from 05 overlaps the card from 11.
        assertEquals("[redacted:phone]", Mask.scrub("05-11-2026 020 7946 0958"));
    }

    @Test
    void aWordEdgeIsAsciiOnEveryJdk() {
        assertEquals("caf\u00e9 [redacted:apikey]", Mask.scrub("caf\u00e9 sk-abcdefghijklmnop1234"));
        assertEquals("\u00e9[redacted:apikey]", Mask.scrub("\u00e9sk-abcdefghijklmnop1234"));
        assertEquals("a_sk-abcdefghijklmnop1234", Mask.scrub("a_sk-abcdefghijklmnop1234"));
    }

    @Test
    void jsonIsMaskedValueByValueLeavingIdsAndNumbersAlone() {
        String masked = Mask.PLAIN.body(("{\"id\":\"chatcmpl-0123456789abcdefghijklmnopqrstuv\",\"model\":\"gpt-4o\",\"seed\":4111111111111111,"
                + "\"price\":1.50e3,\"user\":\"ana@example.com\",\"messages\":[{\"role\":\"user\",\"content\":\"ana@example.com\"}]}").getBytes(StandardCharsets.UTF_8),
                "application/json");
        for (String want : new String[] {
            "\"id\":\"chatcmpl-0123456789abcdefghijklmnopqrstuv\"", "\"seed\":4111111111111111", "\"price\":1.50e3",
            "\"user\":\"[redacted:email]\"", "\"content\":\"[redacted:email]\"", "\"role\":\"user\""}) {
            assertTrue(masked.contains(want), masked + " lacks " + want);
        }
    }

    @Test
    void anEventStreamIsMaskedLineByLine() {
        String stream = Mask.PLAIN.body("event: delta\ndata: {\"text\":\"ana@example.com\"}\n\ndata: [DONE]\n\n".getBytes(StandardCharsets.UTF_8),
                "text/event-stream");
        assertEquals("event: delta\ndata: {\"text\":\"[redacted:email]\"}\n\ndata: [DONE]\n\n", stream);
    }

    @Test
    void ndjsonAndPlainTextAreMasked() {
        assertEquals("{\"a\":\"[redacted:email]\"}\n{\"a\":\"x\"}",
                Mask.PLAIN.body("{\"a\":\"ana@example.com\"}\n{\"a\":\"x\"}".getBytes(StandardCharsets.UTF_8), "application/x-ndjson"));
        assertEquals("write to [redacted:email]", Mask.PLAIN.body("write to ana@example.com".getBytes(StandardCharsets.UTF_8), "text/plain"));
    }

    @Test
    void aTextTooDeepForTheRegexEngineIsNeverLeftAsItWas() {
        String hostile = "x@" + "a.".repeat(200_000) + "b";
        String masked = Mask.scrub(hostile);
        assertTrue(masked.equals("[redacted:text]") || masked.equals("[redacted:email]"), masked.substring(0, Math.min(80, masked.length())));
    }

    @Test
    void unicodeSpacesSeparateAsJavaScriptsDo() {
        for (String space : new String[] {"\u00a0", "\u2003", "\u2028", "\ufeff", "\u3000", "\u000b"}) {
            assertEquals("Authorization: [redacted:auth]", Mask.scrub("Authorization: Bearer" + space + "abcdefghijklmnop"), space);
            String credentials = "see ftp://u:p" + space + "w@h";
            assertEquals(credentials, Mask.scrub(credentials), "a space ends a password in JavaScript, so nothing is masked");
        }
        assertEquals("Bearer\u0085abcdefghijklmnop", Mask.scrub("Bearer\u0085abcdefghijklmnop"), "NEL is not a space in JavaScript");
    }

    @Test
    void aTextWithManyPrivateKeyHeadersIsMaskedWholeAndQuickly() {
        String hostile = "-----BEGIN PRIVATE KEY-----".repeat(100_000);
        long start = System.nanoTime();
        assertEquals("[redacted:text]", Mask.scrub(hostile));
        assertTrue(System.nanoTime() - start < 500_000_000L);
        String two = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY----- and -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
        assertEquals("[redacted:key] and [redacted:key]", Mask.scrub(two));
    }

    @Test
    void aBodyOfManyNumbersIsMaskedWithoutHoldingItAsObjects() {
        int size = 4 << 20;
        byte[] numbers = ("[" + "1,".repeat(size / 2 - 1) + "1]").getBytes(StandardCharsets.UTF_8);
        com.sun.management.ThreadMXBean threads = (com.sun.management.ThreadMXBean) java.lang.management.ManagementFactory.getThreadMXBean();
        long before = threads.getThreadAllocatedBytes(Thread.currentThread().getId());
        String masked = Mask.PLAIN.body(numbers, "application/json");
        long allocated = threads.getThreadAllocatedBytes(Thread.currentThread().getId()) - before;
        assertEquals(numbers.length, masked.length());
        assertTrue(allocated < 12L * size, "masking " + size + " bytes allocated " + allocated);
    }

    @Test
    void aValueThatIsNotAStringIsMaskedThroughWhateverHoldsIt() {
        Object plain = Traits.plain(Map.of("emails", new String[] {"ana@example.com"}, "set", java.util.Set.of("ana@example.com"),
                "opt", java.util.Optional.of("ana@example.com"), "nested", Map.of("k", java.util.List.of("ana@example.com"))), 0);
        String written = Json.write(Mask.masked(Mask.PLAIN, plain));
        assertTrue(!written.contains("ana@example.com") && written.split("redacted:email", -1).length == 5, written);
    }

    @Test
    void jsonThatIsNotWholeIsNotJson() {
        for (String broken : new String[] {"{\"a\":1} trailing", "{\"a\":}", "[1,]", "{\"a\":01}", "{\"a\":\"\\x\"}", "\"unclosed"}) {
            org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class, () -> Json.parse(broken), broken);
        }
        assertEquals("{\"a\":[1,2.5,true,null,\"\u00e9\\n\"]}", Json.write(Json.parse(" {\"a\" : [1, 2.5, true, null, \"\u00e9\\n\"]} ")));
    }
}
