package com.cortad.spring;

import com.cortad.Incoming;
import com.cortad.Turn;
import jakarta.servlet.AsyncEvent;
import jakarta.servlet.AsyncListener;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.core.Ordered;

/**
 * Opens a turn for each request a servlet app serves: model calls made on the request's thread join it,
 * and what the person received is copied as the app writes it. The turn is the thread's own, so it
 * works with virtual threads; work handed to another thread joins it through {@code Cortad.carry}.
 */
public final class CortadFilter implements Filter, Ordered {
    @Override
    public int getOrder() {
        return Ordered.HIGHEST_PRECEDENCE + 1;
    }

    @Override
    public void doFilter(ServletRequest req, ServletResponse res, FilterChain chain) throws IOException, ServletException {
        Turn turn = req instanceof HttpServletRequest && res instanceof HttpServletResponse && Turn.current() == null
                ? Turn.open()
                : null;
        if (turn == null) {
            chain.doFilter(req, res);
            return;
        }
        HttpServletRequest request;
        TappedResponse response;
        try {
            request = TappedRequest.of((HttpServletRequest) req, turn);
            response = new TappedResponse((HttpServletResponse) res, turn);
        } catch (RuntimeException | LinkageError fault) {
            Turn.stopWatching(fault);
            chain.doFilter(req, res);
            return;
        }
        Throwable thrown = null;
        Turn.Scope scope = turn.enter();
        try {
            chain.doFilter(request, response);
        } catch (IOException | ServletException | RuntimeException | Error e) {
            thrown = e;
            throw e;
        } finally {
            scope.close();
            if (thrown == null && request.isAsyncStarted()) {
                request.getAsyncContext().addListener(new Settle(turn, request, response));
            } else {
                if (thrown == null) {
                    response.settle();
                }
                finish(turn, request, response, thrown);
            }
        }
    }

    private static void finish(Turn turn, HttpServletRequest request, HttpServletResponse response, Throwable thrown) {
        try {
            turn.deliveredType(response.getContentType());
            turn.finish(turn.called() ? incoming(request) : null, response.getStatus(), thrown);
        } catch (RuntimeException | LinkageError fault) {
            Turn.stopWatching(fault);
        }
    }

    private static Incoming incoming(HttpServletRequest request) {
        String cookies = String.join("; ", Collections.list(request.getHeaders("Cookie")));
        return new Incoming(request.getHeader("X-User-Id"), request.getHeader("Authorization"),
                cookies.isEmpty() ? null : cookies, request.getHeader("X-Cortad-Visit"),
                request.getQueryString(), request.getRequestURI());
    }

    /** Settles the turn when a request that went asynchronous completes. */
    private static final class Settle implements AsyncListener {
        private final Turn turn;
        private final HttpServletRequest request;
        private final HttpServletResponse response;
        private final AtomicReference<Throwable> thrown = new AtomicReference<>();

        Settle(Turn turn, HttpServletRequest request, HttpServletResponse response) {
            this.turn = turn;
            this.request = request;
            this.response = response;
        }

        @Override
        public void onComplete(AsyncEvent event) {
            finish(turn, request, response, thrown.get());
        }

        @Override
        public void onTimeout(AsyncEvent event) {
            thrown.compareAndSet(null, new IOException("the request timed out"));
        }

        @Override
        public void onError(AsyncEvent event) {
            thrown.compareAndSet(null, event.getThrowable());
        }

        @Override
        public void onStartAsync(AsyncEvent event) {
            event.getAsyncContext().addListener(this);
        }
    }
}
