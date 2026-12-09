package com.cortad.net;

import java.io.IOException;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.net.Authenticator;
import java.net.CookieHandler;
import java.net.ProxySelector;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandler;
import java.net.http.HttpResponse.PushPromiseHandler;
import java.net.http.WebSocket;
import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;

/**
 * A {@link HttpClient} that hands every call to the client it wraps exactly once, as it was given, and
 * watches it on the way. A model call's body goes through a publisher and a handler that copy what
 * passes; the response is the provider's, byte for byte.
 *
 * <p>The methods the JDK added after 17 (shutdown, close) are declared without {@code @Override}
 * because this compiles for 17; on a later JDK they override and reach the wrapped client.
 */
public final class WatchedClient extends HttpClient {
    private final HttpClient delegate;

    private WatchedClient(HttpClient delegate) {
        this.delegate = delegate;
    }

    public static HttpClient of(HttpClient client) {
        return client instanceof WatchedClient ? client : new WatchedClient(client);
    }

    /** A builder that hands out watched clients; every other call reaches the builder it wraps. */
    public static HttpClient.Builder of(HttpClient.Builder builder) {
        return (HttpClient.Builder) Proxy.newProxyInstance(
                HttpClient.Builder.class.getClassLoader(), new Class<?>[] {HttpClient.Builder.class},
                (proxy, method, args) -> {
                    try {
                        Object result = method.invoke(builder, args);
                        if (result == builder) {
                            return proxy;
                        }
                        return result instanceof HttpClient built ? of(built) : result;
                    } catch (InvocationTargetException e) {
                        throw e.getCause();
                    }
                });
    }

    @Override
    public <T> HttpResponse<T> send(HttpRequest request, BodyHandler<T> handler) throws IOException, InterruptedException {
        Watch watch = Watch.of(request);
        if (watch == null) {
            return delegate.send(request, handler);
        }
        try {
            HttpResponse<T> response = delegate.send(watch.request(), watch.handler(handler));
            watch.completed(response, null);
            return response;
        } catch (IOException | InterruptedException | RuntimeException e) {
            watch.completed(null, e);
            throw e;
        }
    }

    @Override
    public <T> CompletableFuture<HttpResponse<T>> sendAsync(HttpRequest request, BodyHandler<T> handler) {
        Watch watch = Watch.of(request);
        if (watch == null) {
            return delegate.sendAsync(request, handler);
        }
        CompletableFuture<HttpResponse<T>> sent = delegate.sendAsync(watch.request(), watch.handler(handler));
        sent.whenComplete(watch::completed);
        return sent;
    }

    @Override
    public <T> CompletableFuture<HttpResponse<T>> sendAsync(
            HttpRequest request, BodyHandler<T> handler, PushPromiseHandler<T> pushPromiseHandler) {
        Watch watch = Watch.of(request);
        if (watch == null) {
            return delegate.sendAsync(request, handler, pushPromiseHandler);
        }
        CompletableFuture<HttpResponse<T>> sent = delegate.sendAsync(watch.request(), watch.handler(handler), pushPromiseHandler);
        sent.whenComplete(watch::completed);
        return sent;
    }

    @Override
    public Optional<CookieHandler> cookieHandler() {
        return delegate.cookieHandler();
    }

    @Override
    public Optional<Duration> connectTimeout() {
        return delegate.connectTimeout();
    }

    @Override
    public Redirect followRedirects() {
        return delegate.followRedirects();
    }

    @Override
    public Optional<ProxySelector> proxy() {
        return delegate.proxy();
    }

    @Override
    public SSLContext sslContext() {
        return delegate.sslContext();
    }

    @Override
    public SSLParameters sslParameters() {
        return delegate.sslParameters();
    }

    @Override
    public Optional<Authenticator> authenticator() {
        return delegate.authenticator();
    }

    @Override
    public Version version() {
        return delegate.version();
    }

    @Override
    public Optional<Executor> executor() {
        return delegate.executor();
    }

    @Override
    public WebSocket.Builder newWebSocketBuilder() {
        return delegate.newWebSocketBuilder();
    }

    public void shutdown() {
        Newer.call(delegate, "shutdown");
    }

    public void shutdownNow() {
        Newer.call(delegate, "shutdownNow");
    }

    public boolean awaitTermination(Duration duration) throws InterruptedException {
        return Newer.awaitTermination(delegate, duration);
    }

    public boolean isTerminated() {
        return Newer.isTerminated(delegate);
    }

    public void close() {
        Newer.call(delegate, "close");
    }
}
