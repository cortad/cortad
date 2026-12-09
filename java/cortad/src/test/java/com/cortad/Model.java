package com.cortad;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.zip.GZIPOutputStream;

/**
 * Stands in for a provider: OpenAI's chat, whole or streamed, over HTTP/1.1; a search the app calls on
 * the way; and what it was sent, kept as received.
 */
public final class Model implements AutoCloseable {
    public static final String ANSWER = "{\"id\":\"c1\",\"object\":\"chat.completion\",\"model\":\"gpt-test\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\",\"content\":\"Your claim is open.\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":5}}";
    public static final String EVENTS = "data: {\"id\":\"c1\",\"model\":\"gpt-test\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Your claim \"}}]}\n\n"
            + "data: {\"id\":\"c1\",\"model\":\"gpt-test\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"is open.\"}}]}\n\n";
    public static final String END = "data: {\"id\":\"c1\",\"model\":\"gpt-test\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";

    private final HttpServer server;
    public final List<String> received = new CopyOnWriteArrayList<>();

    public Model() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", this::serve);
        server.start();
    }

    public String url() {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    private void serve(HttpExchange exchange) throws IOException {
        String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
        received.add(body);
        String path = exchange.getRequestURI().getPath();
        String query = exchange.getRequestURI().getQuery() == null ? "" : exchange.getRequestURI().getQuery();
        if (path.equals("/search")) {
            reply(exchange, "application/json", "{\"hits\":1}", false);
        } else if (path.startsWith("/slow/")) {
            pause(1500);
            reply(exchange, "application/json", ANSWER, false);
        } else if (path.equals("/down")) {
            exchange.sendResponseHeaders(503, -1);
            exchange.close();
        } else if (body.contains("\"stream\":true")) {
            stream(exchange, query.contains("cut=1"));
        } else {
            reply(exchange, "application/json", ANSWER, "gzip".equals(exchange.getRequestHeaders().getFirst("Accept-Encoding")));
        }
    }

    private static void pause(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static void reply(HttpExchange exchange, String type, String text, boolean gzip) throws IOException {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", type);
        if (gzip) {
            ByteArrayOutputStream zipped = new ByteArrayOutputStream();
            try (GZIPOutputStream z = new GZIPOutputStream(zipped)) {
                z.write(bytes);
            }
            bytes = zipped.toByteArray();
            exchange.getResponseHeaders().set("Content-Encoding", "gzip");
        }
        exchange.sendResponseHeaders(200, bytes.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(bytes);
        }
    }

    private static void stream(HttpExchange exchange, boolean cut) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
        exchange.sendResponseHeaders(200, 0);
        try (OutputStream out = exchange.getResponseBody()) {
            for (String part : new ArrayList<>(List.of(EVENTS.split("(?<=\n\n)")))) {
                out.write(part.getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
            if (!cut) {
                out.write(END.getBytes(StandardCharsets.UTF_8));
            } else {
                pause(300);
            }
        }
    }

    @Override
    public void close() {
        server.stop(0);
    }
}
