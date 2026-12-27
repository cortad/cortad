package com.cortad.spring;

import com.cortad.Exchange;
import com.cortad.Turn;
import java.net.URI;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.http.HttpHeaders;
import org.springframework.http.client.reactive.ClientHttpRequest;
import org.springframework.http.client.reactive.ClientHttpRequestDecorator;
import org.springframework.web.reactive.function.BodyInserter;
import org.springframework.web.reactive.function.client.ClientRequest;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.ExchangeFilterFunction;
import org.springframework.web.reactive.function.client.ExchangeFunction;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import org.reactivestreams.Publisher;
import org.springframework.core.io.buffer.DataBuffer;

/**
 * Watches what a {@code WebClient} sends. Spring Boot's builder gets it with no line; one made by hand
 * takes it as a filter. The turn is the Reactor context's, where {@code CortadWebFilter} put it, or else
 * the one of the thread that subscribes.
 */
public final class ClientFilter implements ExchangeFilterFunction {
    @Override
    public Mono<ClientResponse> filter(ClientRequest request, ExchangeFunction next) {
        return Mono.deferContextual(ctx -> {
            Exchange exchange = begin(ctx.getOrDefault(Turn.class, null), request);
            if (exchange == null) {
                return next.exchange(request);
            }
            AtomicBoolean answered = new AtomicBoolean();
            return next.exchange(tapped(request, exchange))
                    .doOnError(e -> exchange.failed(e.getClass().getSimpleName(), e.getMessage()))
                    .doOnCancel(() -> {
                        if (!answered.get()) {
                            exchange.aborted("the call was cancelled before its response");
                        }
                    })
                    .map(response -> {
                        answered.set(true);
                        return responded(response, exchange);
                    });
        });
    }

    private static Exchange begin(Turn turn, ClientRequest request) {
        try {
            URI uri = request.url();
            String authority = uri.getRawAuthority();
            if (authority == null) {
                return null;
            }
            String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
            return Exchange.begin(turn, request.method().name(), authority.substring(authority.lastIndexOf('@') + 1), path);
        } catch (RuntimeException | LinkageError fault) {
            Exchange.stopWatching(fault);
            return null;
        }
    }

    private static ClientResponse responded(ClientResponse response, Exchange exchange) {
        try {
            HttpHeaders headers = response.headers().asHttpHeaders();
            exchange.responded(response.statusCode().value(), headers.getFirst(HttpHeaders.CONTENT_TYPE),
                    headers.getFirst(HttpHeaders.CONTENT_ENCODING));
            if (!exchange.keepsBytes()) {
                exchange.ended();
                return response;
            }
            return response.mutate()
                    .body(body -> body
                            .doOnNext(buffer -> Buffers.each(buffer, exchange::received))
                            .doOnComplete(exchange::ended)
                            .doOnError(e -> exchange.aborted(e.getMessage()))
                            .doOnCancel(exchange::closed))
                    .build();
        } catch (RuntimeException | LinkageError fault) {
            Exchange.stopWatching(fault);
            return response;
        }
    }

    /** The request with a body that copies what is written, or the request itself when it is not a model call. */
    @SuppressWarnings({"unchecked", "rawtypes"})
    private static ClientRequest tapped(ClientRequest request, Exchange exchange) {
        if (!exchange.keepsBytes()) {
            return request;
        }
        try {
            BodyInserter original = request.body();
            BodyInserter<?, ClientHttpRequest> tap = (message, context) ->
                    original.insert(new Writing(message, exchange), context);
            return ClientRequest.from(request).body(tap).build();
        } catch (RuntimeException | LinkageError fault) {
            Exchange.stopWatching(fault);
            return request;
        }
    }

    private static final class Writing extends ClientHttpRequestDecorator {
        private final Exchange exchange;

        Writing(ClientHttpRequest delegate, Exchange exchange) {
            super(delegate);
            this.exchange = exchange;
        }

        @Override
        public Mono<Void> writeWith(Publisher<? extends DataBuffer> body) {
            return super.writeWith(Flux.from(body)
                    .doOnSubscribe(subscription -> exchange.resent())
                    .doOnNext(buffer -> Buffers.each(buffer, exchange::sent)));
        }

        @Override
        public Mono<Void> writeAndFlushWith(Publisher<? extends Publisher<? extends DataBuffer>> body) {
            return super.writeAndFlushWith(Flux.from(body).map(inner -> Flux.from(inner)
                    .doOnNext(buffer -> Buffers.each(buffer, exchange::sent))));
        }
    }
}
