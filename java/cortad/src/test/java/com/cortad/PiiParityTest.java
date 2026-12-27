package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Texts and what {@code scrub} of js/pii.mjs makes of each, one pair per entry of
 * {@code pii-parity.json}: secrets and identifiers of every kind, set among every sort of space, edge and
 * accented letter. Regenerate with {@code JSON.stringify(texts.map((t) => [t, scrub(t)]))} under node.
 */
class PiiParityTest {
    @Test
    void everyTextIsMaskedAsJavaScriptMasksIt() throws IOException {
        List<?> pairs;
        try (InputStream in = PiiParityTest.class.getResourceAsStream("pii-parity.json")) {
            pairs = (List<?>) Json.parse(new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        assertTrue(pairs.size() > 2000, "the corpus is " + pairs.size() + " pairs");
        for (Object pair : pairs) {
            List<?> text = (List<?>) pair;
            assertEquals(text.get(1), Mask.scrub((String) text.get(0)), Json.write(text.get(0)));
        }
    }
}
