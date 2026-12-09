package com.cortad;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Random;
import java.util.zip.DeflaterOutputStream;
import java.util.zip.GZIPOutputStream;
import org.junit.jupiter.api.Test;

class DecodeTest {
    private static final byte[] PLAIN = words(60_000);

    /** Words from a seeded generator, so the compressed stream is long and cutting it halfway loses real text. */
    private static byte[] words(int n) {
        Random random = new Random(7);
        StringBuilder text = new StringBuilder();
        for (int i = 0; i < n; i++) {
            text.append(Long.toString(random.nextLong() & 0xffffffL, 36)).append(' ');
        }
        return text.toString().getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] gzip(byte[] bytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPOutputStream z = new GZIPOutputStream(out)) {
            z.write(bytes);
        }
        return out.toByteArray();
    }

    private static byte[] zlib(byte[] bytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (DeflaterOutputStream z = new DeflaterOutputStream(out)) {
            z.write(bytes);
        }
        return out.toByteArray();
    }

    @Test
    void wholeStreamsDecodeToTheirBytes() throws Exception {
        assertArrayEquals(PLAIN, Decode.body(gzip(PLAIN), "gzip"));
        assertArrayEquals(PLAIN, Decode.body(gzip(PLAIN), "x-gzip"));
        assertArrayEquals(PLAIN, Decode.body(zlib(PLAIN), "deflate"));
        assertArrayEquals(PLAIN, Decode.body(PLAIN, ""));
        assertArrayEquals(PLAIN, Decode.body(PLAIN, "gzip"), "a body a client already decompressed is left as it is");
    }

    @Test
    void aStreamCutShortKeepsWhatItCarried() throws Exception {
        for (String encoding : new String[] {"gzip", "deflate"}) {
            byte[] whole = encoding.equals("gzip") ? gzip(PLAIN) : zlib(PLAIN);
            byte[] kept = Decode.body(Arrays.copyOf(whole, whole.length / 2), encoding);
            assertTrue(kept.length > PLAIN.length / 4, encoding + " kept " + kept.length + " of " + PLAIN.length);
            assertArrayEquals(Arrays.copyOf(PLAIN, kept.length), kept);
        }
    }

    @Test
    void aStreamWithNoBeginningOrAnEncodingWeCannotReadIsNothing() throws Exception {
        assertEquals(0, Decode.body(Arrays.copyOf(gzip(PLAIN), 5), "gzip").length);
        assertEquals(0, Decode.body(PLAIN, "br").length);
    }

    @Test
    void aBodyThatInflatesPastTheLimitIsCutAtTheLimit() throws Exception {
        byte[] zeros = new byte[Decode.MOST_INFLATED + (1 << 20)];
        assertEquals(Decode.MOST_INFLATED, Decode.body(gzip(zeros), "gzip").length);
    }
}
