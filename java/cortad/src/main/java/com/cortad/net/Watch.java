package com.cortad.net;

import com.cortad.Exchange;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandler;
import java.util.Optional;

/** One request the {@link WatchedClient} is watching: what to hand the wrapped client, and what it did. */
final class Watch {
    private final Exchange exchange;
    private final HttpRequest original;

    private Watch(Exchange exchange, HttpRequest original) {
        this.exchange = exchange;
        this.original = original;
    }

    /** The watch of a request, or null when it is not watched. */
    static Watch of(HttpRequest request) {
        URI uri = request.uri();
        String authority = uri == null ? null : uri.getRawAuthority();
        if (authority == null) {
            return null;
        }
        String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
        Exchange exchange = Exchange.begin(request.method(), authority.substring(authority.lastIndexOf('@') + 1), path);
        return exchange == null ? null : new Watch(exchange, request);
    }

    /** The request for the wrapped client: the app's own, unless a model call's body has to be copied as it is written. */
    HttpRequest request() {
        return exchange.keepsBytes() && original.bodyPublisher().isPresent() ? new TappedRequest(original, exchange) : original;
    }

    <T> BodyHandler<T> handler(BodyHandler<T> app) {
        return info -> {
            exchange.responded(info.statusCode(),
                    info.headers().firstValue("Content-Type").orElse(""),
                    info.headers().firstValue("Content-Encoding").orElse(""));
            return exchange.keepsBytes() ? new TappedSubscriber<>(app.apply(info), exchange) : app.apply(info);
        };
    }

    /** The call has returned or failed. A model call's end is the body's, seen by its subscriber. */
    void completed(HttpResponse<?> response, Throwable failure) {
        if (failure != null) {
            exchange.failed(failure.getClass().getSimpleName(), failure.getMessage());
        } else if (!exchange.keepsBytes()) {
            exchange.ended();
        }
    }

    private static final class TappedRequest extends HttpRequest {
        private final HttpRequest delegate;
        private final Exchange exchange;

        TappedRequest(HttpRequest delegate, Exchange exchange) {
            this.delegate = delegate;
            this.exchange = exchange;
        }

        @Override
        public Optional<BodyPublisher> bodyPublisher() {
            return delegate.bodyPublisher().map(publisher -> new TappedPublisher(publisher, exchange));
        }

        @Override
        public String method() {
            return delegate.method();
        }

        @Override
        public Optional<java.time.Duration> timeout() {
            return delegate.timeout();
        }

        @Override
        public boolean expectContinue() {
            return delegate.expectContinue();
        }

        @Override
        public URI uri() {
            return delegate.uri();
        }

        @Override
        public Optional<java.net.http.HttpClient.Version> version() {
            return delegate.version();
        }

        @Override
        public java.net.http.HttpHeaders headers() {
            return delegate.headers();
        }
    }
}
