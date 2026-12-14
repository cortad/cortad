package com.cortad.spring;

import com.cortad.Cortad;
import com.cortad.Incoming;
import com.cortad.Turn;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.reactivestreams.Publisher;
import org.springframework.core.Ordered;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.http.HttpHeaders;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.http.server.reactive.ServerHttpRequestDecorator;
import org.springframework.http.server.reactive.ServerHttpResponse;
import org.springframework.http.server.reactive.ServerHttpResponseDecorator;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/**
 * Opens a turn for each request a WebFlux app serves and puts it in the Reactor context, where the
 * {@code WebClient} filter finds it: there is no thread to hold it here. {@link #identify} and
 * {@link #conversation} name the person and conversation from inside a reactive chain.
 */
public final class CortadWebFilter implements WebFilter, Ordered {
    private static final int MOST_BODY = 256 << 10;

    @Override
    public int getOrder() {
        return Ordered.HIGHEST_PRECEDENCE + 1;
    }

    /** Names the person of the turn this chain belongs to, as {@code Cortad.identify} does on a thread. */
    public static Mono<Void> identify(String userId, java.util.Map<String, ?> traits) {
        return Mono.deferContextual(ctx -> {
            Cortad.identify(ctx.getOrDefault(Turn.class, null), userId, traits);
            return Mono.empty();
        });
    }

    /** Names the conversation of the turn this chain belongs to. */
    public static Mono<Void> conversation(String id) {
        return Mono.deferContextual(ctx -> {
            Cortad.conversation(ctx.getOrDefault(Turn.class, null), id);
            return Mono.empty();
        });
    }

    /**
     * Masks words the app knows anywhere in the turn of the request this chain belongs to, as
     * {@code Cortad.hide} does on a thread, with its limits and its warnings: in a chain with no request it
     * does nothing and warns once.
     */
    public static Mono<Void> hide(String... phrases) {
        return Mono.deferContextual(ctx -> {
            Cortad.hide(ctx.getOrDefault(Turn.class, null), phrases);
            return Mono.empty();
        });
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
        Turn turn = Turn.open();
        if (turn == null) {
            return chain.filter(exchange);
        }
        ServerWebExchange tapped;
        Incoming incoming;
        try {
            tapped = exchange.mutate()
                    .request(new Request(exchange.getRequest(), turn))
                    .response(new Response(exchange.getResponse(), turn))
                    .build();
            // Read now, whichever server runs this: a request may be gone by the time its response ends.
            incoming = incoming(exchange.getRequest());
        } catch (RuntimeException | LinkageError fault) {
            Turn.stopWatching(fault);
            return chain.filter(exchange);
        }
        AtomicReference<Throwable> thrown = new AtomicReference<>();
        return chain.filter(tapped)
                .doOnError(thrown::set)
                .contextWrite(ctx -> ctx.put(Turn.class, turn))
                .doFinally(signal -> finish(turn, incoming, exchange.getResponse(), thrown.get()));
    }

    private static void finish(Turn turn, Incoming incoming, ServerHttpResponse response, Throwable thrown) {
        try {
            turn.finish(turn.called() ? incoming : null, status(turn, response), thrown);
        } catch (RuntimeException | LinkageError fault) {
            Turn.stopWatching(fault);
        }
    }

    // A server recycles the response once its person has gone, and reading it then throws: the turn
    // still ends, marked as one its person left.
    private static int status(Turn turn, ServerHttpResponse response) {
        try {
            return response.getStatusCode() == null ? 0 : response.getStatusCode().value();
        } catch (IllegalStateException recycled) {
            turn.abort();
            return 0;
        }
    }

    private static Incoming incoming(ServerHttpRequest request) {
        HttpHeaders headers = request.getHeaders();
        URI uri = request.getURI();
        return Incoming.of(null, name -> values(headers, name), headers.getFirst(HttpHeaders.COOKIE), uri.getRawQuery(), uri.getRawPath());
    }

    // HttpHeaders.get takes an Object in Spring 6 and a String in Spring 7, so a call built against one
    // breaks on the other; forEach links against both.
    private static List<String> values(HttpHeaders headers, String name) {
        List<String> found = new ArrayList<>();
        headers.forEach((key, values) -> {
            if (key.equalsIgnoreCase(name)) {
                found.addAll(values);
            }
        });
        return found;
    }

    private static final class Request extends ServerHttpRequestDecorator {
        private final Turn turn;

        Request(ServerHttpRequest delegate, Turn turn) {
            super(delegate);
            this.turn = turn;
        }

        @Override
        public Flux<DataBuffer> getBody() {
            boolean readable = ContentTypes.isJson(getHeaders().getFirst(HttpHeaders.CONTENT_TYPE))
                    && getHeaders().getContentLength() <= MOST_BODY;
            return readable ? super.getBody().doOnNext(buffer -> Buffers.each(buffer, turn::body)) : super.getBody();
        }
    }

    private static final class Response extends ServerHttpResponseDecorator {
        private final Turn turn;

        Response(ServerHttpResponse delegate, Turn turn) {
            super(delegate);
            this.turn = turn;
        }

        @Override
        public Mono<Void> writeWith(Publisher<? extends DataBuffer> body) {
            return super.writeWith(Flux.from(body).doOnNext(this::keep));
        }

        @Override
        public Mono<Void> writeAndFlushWith(Publisher<? extends Publisher<? extends DataBuffer>> body) {
            return super.writeAndFlushWith(Flux.from(body).map(inner -> Flux.from(inner).doOnNext(this::keep)));
        }

        private void keep(DataBuffer buffer) {
            if (turn.answering()) {
                String type = getHeaders().getFirst(HttpHeaders.CONTENT_TYPE);
                Buffers.each(buffer, (bytes, off, n) -> turn.deliver(bytes, off, n, type));
            }
        }
    }
}
