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
import java.security.Principal;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.core.Ordered;

/**
 * Opens a turn for each request a servlet app serves: model calls made on the request's thread join it,
 * and what the person received is copied as the app writes it. The turn is the thread's own, so it
 * works with virtual threads; work handed to another thread joins it through {@code Cortad.carry}.
 */
public final class CortadFilter implements Filter, Ordered {
    // Just inside Spring Security's filter chain, which runs at -100 unless the app moves it: there the
    // request's user principal is the one it authenticated, and the app's handlers still run inside.
    static final int ORDER = -99;

    @Override
    public int getOrder() {
        return ORDER;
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
            // Read on the request's own thread, where Spring Security still holds who it authenticated.
            String signedIn = signedIn(request);
            if (thrown == null && request.isAsyncStarted()) {
                // Read now: the server recycles the request with the response once its person has gone.
                request.getAsyncContext().addListener(new Settle(turn, incoming(turn, request, signedIn), response));
            } else {
                if (thrown == null) {
                    response.settle();
                }
                finish(turn, turn.called() ? incoming(turn, request, signedIn) : null, response, thrown);
            }
        }
    }

    private static String signedIn(HttpServletRequest request) {
        try {
            Principal principal = request.getUserPrincipal();
            return principal == null ? null : principal.getName();
        } catch (RuntimeException | LinkageError unreadable) {
            return null;
        }
    }

    private static void finish(Turn turn, Incoming incoming, HttpServletResponse response, Throwable thrown) {
        try {
            int status = 0;
            try {
                turn.deliveredType(response.getContentType());
                status = response.getStatus();
            } catch (IllegalStateException recycled) {
                // The server recycled the response once its person had gone.
                turn.abort();
            }
            turn.finish(turn.called() ? incoming : null, status, thrown);
        } catch (RuntimeException | LinkageError fault) {
            Turn.stopWatching(fault);
        }
    }

    private static Incoming incoming(Turn turn, HttpServletRequest request, String signedIn) {
        try {
            String cookies = String.join("; ", headers(request, "Cookie"));
            return Incoming.of(signedIn, name -> headers(request, name),
                    cookies.isEmpty() ? null : cookies, request.getQueryString(), request.getRequestURI());
        } catch (RuntimeException | LinkageError fault) {
            Turn.stopWatching(fault);
            return null;
        }
    }

    // A container may refuse a header's values to the app, and then gives none.
    private static List<String> headers(HttpServletRequest request, String name) {
        Enumeration<String> values = request.getHeaders(name);
        return values == null ? List.of() : Collections.list(values);
    }

    /** Settles the turn when a request that went asynchronous completes. */
    private static final class Settle implements AsyncListener {
        private final Turn turn;
        private final Incoming incoming;
        private final HttpServletResponse response;
        private final AtomicReference<Throwable> thrown = new AtomicReference<>();

        Settle(Turn turn, Incoming incoming, HttpServletResponse response) {
            this.turn = turn;
            this.incoming = incoming;
            this.response = response;
        }

        @Override
        public void onComplete(AsyncEvent event) {
            finish(turn, incoming, response, thrown.get());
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
