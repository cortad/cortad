package com.cortad.spring;

import com.cortad.Turn;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import java.io.IOException;

/** A request whose JSON body is copied as the app reads it, for the person and conversation ids in it. */
final class TappedRequest extends HttpServletRequestWrapper {
    private static final int MOST_BODY = 256 << 10;

    private final Turn turn;
    private Input input;

    private TappedRequest(HttpServletRequest request, Turn turn) {
        super(request);
        this.turn = turn;
    }

    /** The request itself unless its body is JSON of a size worth reading. */
    static HttpServletRequest of(HttpServletRequest request, Turn turn) {
        boolean readable = ContentTypes.isJson(request.getContentType()) && request.getContentLengthLong() <= MOST_BODY;
        return readable ? new TappedRequest(request, turn) : request;
    }

    @Override
    public ServletInputStream getInputStream() throws IOException {
        ServletInputStream stream = super.getInputStream();
        if (input == null || input.delegate != stream) {
            input = new Input(stream, turn);
        }
        return input;
    }

    private static final class Input extends ServletInputStream {
        private final ServletInputStream delegate;
        private final Turn turn;
        private final byte[] one = new byte[1];

        Input(ServletInputStream delegate, Turn turn) {
            this.delegate = delegate;
            this.turn = turn;
        }

        @Override
        public int read() throws IOException {
            int b = delegate.read();
            if (b >= 0) {
                one[0] = (byte) b;
                turn.body(one, 0, 1);
            }
            return b;
        }

        @Override
        public int read(byte[] bytes, int off, int len) throws IOException {
            int n = delegate.read(bytes, off, len);
            if (n > 0) {
                turn.body(bytes, off, n);
            }
            return n;
        }

        @Override
        public int available() throws IOException {
            return delegate.available();
        }

        @Override
        public void close() throws IOException {
            delegate.close();
        }

        @Override
        public boolean isFinished() {
            return delegate.isFinished();
        }

        @Override
        public boolean isReady() {
            return delegate.isReady();
        }

        @Override
        public void setReadListener(ReadListener listener) {
            delegate.setReadListener(listener);
        }
    }
}
