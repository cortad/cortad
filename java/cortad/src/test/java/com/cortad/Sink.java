package com.cortad;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.GZIPInputStream;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Stands in for Cortad: checks each delivery's signature as the API does and keeps the raw turns it
 * carried.
 */
public final class Sink implements AutoCloseable {
    public static final String KEY = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx";

    private final HttpServer server;
    private final List<Doc> turns = new CopyOnWriteArrayList<>();
    private final List<Doc> batches = new CopyOnWriteArrayList<>();
    public final AtomicInteger posts = new AtomicInteger();
    /** When each signed delivery arrived, in milliseconds from an arbitrary start. */
    public final List<Long> postTimes = new CopyOnWriteArrayList<>();
    /** The unpacked size of each delivery that was accepted, in bytes. */
    public final List<Integer> sizes = new CopyOnWriteArrayList<>();
    public final List<Integer> answers = new CopyOnWriteArrayList<>(List.of(202));

    /** Cortad pointed at a new sink with a good key, as an app would have it in its environment. */
    public static Sink on() throws IOException {
        Sink sink = new Sink();
        Config.reset();
        Wire.idleMillis = 5;
        Wire.backoffMillis = 1000;
        Wire.reader = Encoder::raw;
        // The header these apps' own gateway sets to the person it signed in, named to Cortad.
        Config.environment = Map.of("CORTAD_API_KEY", KEY, "CORTAD_URL", sink.url(), "CORTAD_USER_HEADER", "X-User-Id")::get;
        return sink;
    }

    /** What the app's id for a person or a conversation leaves as: an HMAC keyed with the API key. */
    public static String digest(String kind, String id) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(KEY.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(("cortad:" + kind + ":" + id).getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private Sink() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            byte[] body = exchange.getRequestBody().readAllBytes();
            int status = 202;
            if (!exchange.getRequestURI().getPath().equals("/api/v1/turns") || !signed(exchange.getRequestHeaders(), body)) {
                status = 401;
            } else {
                int n = posts.getAndIncrement();
                postTimes.add(System.nanoTime() / 1_000_000);
                status = answers.get(Math.min(n, answers.size() - 1));
                if (status < 300) {
                    try (GZIPInputStream z = new GZIPInputStream(new java.io.ByteArrayInputStream(body))) {
                        byte[] unpacked = z.readAllBytes();
                        sizes.add(unpacked.length);
                        Doc batch = new Doc(Json.parse(new String(unpacked, StandardCharsets.UTF_8)));
                        batches.add(batch);
                        for (Doc raw : batch.at("raw").items()) {
                            turns.add(raw);
                        }
                    }
                }
            }
            exchange.sendResponseHeaders(status, -1);
            exchange.close();
        });
        server.start();
    }

    public String url() {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    public List<Doc> batches() {
        return batches;
    }

    /** The turns once n have arrived, flushing the way until then. */
    public List<Doc> wait(int n) throws InterruptedException {
        long deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
        while (System.nanoTime() < deadline) {
            Cortad.flush(Duration.ofMillis(500));
            if (turns.size() >= n) {
                return new ArrayList<>(turns);
            }
            Thread.sleep(10);
        }
        throw new AssertionError(turns.size() + " turns arrived, wanted " + n);
    }

    public List<Doc> turns() {
        return new ArrayList<>(turns);
    }

    private static boolean signed(com.sun.net.httpserver.Headers h, byte[] body) {
        try {
            HexFormat hex = HexFormat.of();
            String digest = hex.formatHex(MessageDigest.getInstance("SHA-256").digest(KEY.getBytes(StandardCharsets.UTF_8)));
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(digest.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            String sum = hex.formatHex(MessageDigest.getInstance("SHA-256").digest(body));
            String signed = "v1." + h.getFirst("X-Cortad-Timestamp") + "." + h.getFirst("X-Cortad-Nonce") + "." + sum;
            String expected = "v1=" + hex.formatHex(mac.doFinal(signed.getBytes(StandardCharsets.UTF_8)));
            return KEY.substring(0, 15).equals(h.getFirst("X-Cortad-Key")) && expected.equals(h.getFirst("X-Cortad-Signature"));
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override
    public void close() {
        Config.reset();
        Config.environment = System::getenv;
        server.stop(0);
    }

    /** A JSON value read for its fields. */
    public static final class Doc {
        private final Object value;

        public Doc(Object value) {
            this.value = value;
        }

        public Doc at(String key) {
            return new Doc(value instanceof Map<?, ?> m ? m.get(key) : null);
        }

        public Doc at(int i) {
            return new Doc(value instanceof List<?> l && i < l.size() ? l.get(i) : null);
        }

        public List<Doc> items() {
            return value instanceof List<?> l ? l.stream().map(Doc::new).toList() : List.of();
        }

        public boolean present() {
            return value != null && !(value instanceof Json.Raw raw && raw.text().equals("null"));
        }

        public String text() {
            return value instanceof String s ? s : value instanceof Json.Raw r ? r.text() : null;
        }

        public String text(String key) {
            return at(key).text();
        }

        public long number(String key) {
            String t = text(key);
            return t == null ? 0 : Long.parseLong(t);
        }

        @Override
        public String toString() {
            return Json.write(value);
        }
    }
}
