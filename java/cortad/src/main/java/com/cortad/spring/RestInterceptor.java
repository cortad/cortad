package com.cortad.spring;

import com.cortad.Exchange;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpRequest;
import org.springframework.http.client.ClientHttpRequestExecution;
import org.springframework.http.client.ClientHttpRequestInterceptor;
import org.springframework.http.client.ClientHttpResponse;

/**
 * Watches what a {@code RestClient} or {@code RestTemplate} sends. Spring Boot's builders get it with no
 * line; one made by hand takes it as an interceptor. The request body is already bytes when an
 * interceptor sees it, so a model call's request is kept as it is; its response is copied as the app reads it.
 */
public final class RestInterceptor implements ClientHttpRequestInterceptor {
    @Override
    public ClientHttpResponse intercept(HttpRequest request, byte[] body, ClientHttpRequestExecution execution) throws IOException {
        Exchange exchange = begin(request, body);
        if (exchange == null) {
            return execution.execute(request, body);
        }
        ClientHttpResponse response;
        try {
            response = execution.execute(request, body);
        } catch (IOException | RuntimeException e) {
            exchange.failed(e.getClass().getSimpleName(), e.getMessage());
            throw e;
        }
        return watch(response, exchange);
    }

    private static Exchange begin(HttpRequest request, byte[] body) {
        try {
            URI uri = request.getURI();
            String authority = uri.getRawAuthority();
            if (authority == null) {
                return null;
            }
            String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
            Exchange exchange = Exchange.begin(request.getMethod().name(), authority.substring(authority.lastIndexOf('@') + 1), path);
            if (exchange != null) {
                exchange.sent(body, 0, body.length);
            }
            return exchange;
        } catch (RuntimeException | LinkageError fault) {
            Exchange.stopWatching(fault);
            return null;
        }
    }

    private static ClientHttpResponse watch(ClientHttpResponse response, Exchange exchange) {
        try {
            HttpHeaders headers = response.getHeaders();
            exchange.responded(response.getStatusCode().value(), headers.getFirst(HttpHeaders.CONTENT_TYPE),
                    headers.getFirst(HttpHeaders.CONTENT_ENCODING));
            if (!exchange.keepsBytes()) {
                exchange.ended();
                return response;
            }
            return new Tapped(response, exchange);
        } catch (IOException | RuntimeException | LinkageError fault) {
            Exchange.stopWatching(fault);
            return response;
        }
    }

    /** The response, whose body copies what the app reads. */
    private static final class Tapped implements ClientHttpResponse {
        private final ClientHttpResponse delegate;
        private final Exchange exchange;
        private InputStream body;

        Tapped(ClientHttpResponse delegate, Exchange exchange) {
            this.delegate = delegate;
            this.exchange = exchange;
        }

        @Override
        public org.springframework.http.HttpStatusCode getStatusCode() throws IOException {
            return delegate.getStatusCode();
        }

        @Override
        public String getStatusText() throws IOException {
            return delegate.getStatusText();
        }

        @Override
        public HttpHeaders getHeaders() {
            return delegate.getHeaders();
        }

        @Override
        public InputStream getBody() throws IOException {
            if (body == null) {
                body = new Reading(delegate.getBody(), exchange);
            }
            return body;
        }

        @Override
        public void close() {
            delegate.close();
            exchange.closed();
        }
    }

    private static final class Reading extends FilterInputStream {
        private final Exchange exchange;
        private final byte[] one = new byte[1];

        Reading(InputStream in, Exchange exchange) {
            super(in);
            this.exchange = exchange;
        }

        @Override
        public int read() throws IOException {
            int b = in.read();
            if (b >= 0) {
                one[0] = (byte) b;
                exchange.received(one, 0, 1);
            } else {
                exchange.ended();
            }
            return b;
        }

        @Override
        public int read(byte[] bytes, int off, int len) throws IOException {
            int n;
            try {
                n = in.read(bytes, off, len);
            } catch (IOException e) {
                exchange.aborted(e.getMessage());
                throw e;
            }
            if (n > 0) {
                exchange.received(bytes, off, n);
            } else if (n < 0) {
                exchange.ended();
            }
            return n;
        }

        @Override
        public long skip(long n) throws IOException {
            byte[] sink = new byte[(int) Math.min(n, 8192)];
            long skipped = 0;
            while (skipped < n) {
                int read = read(sink, 0, (int) Math.min(sink.length, n - skipped));
                if (read < 0) {
                    break;
                }
                skipped += read;
            }
            return skipped;
        }

        @Override
        public boolean markSupported() {
            return false;
        }
    }
}
