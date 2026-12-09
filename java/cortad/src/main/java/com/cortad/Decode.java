package com.cortad;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import java.util.zip.GZIPInputStream;
import java.util.zip.Inflater;
import java.util.zip.InflaterInputStream;

/** A body the app received compressed, decompressed within the limit. */
final class Decode {
    static final int MOST_INFLATED = 16 << 20;

    private Decode() {}

    /** The plain bytes; a body in an encoding the standard library cannot read goes as nothing. */
    static byte[] body(byte[] bytes, String encoding) {
        String how = encoding == null ? "" : encoding.strip().toLowerCase(Locale.ROOT);
        try {
            return switch (how) {
                case "", "identity" -> bytes;
                case "gzip", "x-gzip" -> isGzip(bytes) ? gunzip(bytes) : bytes;
                case "deflate" -> inflate(bytes, !isZlib(bytes));
                default -> new byte[0];
            };
        } catch (IOException unreadable) {
            return new byte[0];
        }
    }

    /** A client that decompresses for the app leaves the header and hands over plain bytes. */
    private static boolean isGzip(byte[] b) {
        return b.length > 2 && (b[0] & 0xff) == 0x1f && (b[1] & 0xff) == 0x8b;
    }

    /** A zlib stream starts with a two byte header that is a multiple of 31; a raw one does not. */
    private static boolean isZlib(byte[] b) {
        return b.length >= 2 && (((b[0] & 0xff) << 8) | (b[1] & 0xff)) % 31 == 0;
    }

    private static byte[] gunzip(byte[] bytes) throws IOException {
        return read(new GZIPInputStream(new ByteArrayInputStream(bytes)));
    }

    private static byte[] inflate(byte[] bytes, boolean raw) throws IOException {
        Inflater inflater = new Inflater(raw);
        try {
            return read(new InflaterInputStream(new ByteArrayInputStream(bytes), inflater));
        } finally {
            inflater.end();
        }
    }

    /** Everything up to the limit that the stream gave before it ended or was cut: a cut stream keeps what it carried. */
    private static byte[] read(InputStream in) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        try (in) {
            while (out.size() < MOST_INFLATED) {
                int n = in.read(chunk, 0, Math.min(chunk.length, MOST_INFLATED - out.size()));
                if (n < 0) {
                    break;
                }
                out.write(chunk, 0, n);
            }
        } catch (IOException cut) {
            // the bytes read before the cut are the body
        }
        return out.toByteArray();
    }
}
