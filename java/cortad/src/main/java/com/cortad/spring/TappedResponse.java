package com.cortad.spring;

import com.cortad.Turn;
import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.WriteListener;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpServletResponseWrapper;
import java.io.IOException;
import java.io.PrintWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;

/**
 * A response that passes everything to the server's own and keeps a copy of what the app wrote once its
 * first model call began. A write that fails because the person went away marks the turn aborted and
 * throws as it would have. A servlet container's writer swallows that failure, so for a writer it is
 * read from the container's own when the app flushes it and when the request ends on a committed response.
 */
final class TappedResponse extends HttpServletResponseWrapper {
    private final Turn turn;
    private Output output;
    private PrintWriter writer;

    TappedResponse(HttpServletResponse response, Turn turn) {
        super(response);
        this.turn = turn;
    }

    @Override
    public ServletOutputStream getOutputStream() throws IOException {
        ServletOutputStream stream = super.getOutputStream();
        if (output == null || output.delegate != stream) {
            output = new Output(stream);
        }
        return output;
    }

    @Override
    public PrintWriter getWriter() throws IOException {
        PrintWriter inner = super.getWriter();
        if (writer == null) {
            writer = new PrintWriter(new Copy(inner));
        }
        return writer;
    }

    /**
     * The request has ended. A writer on a response that is already committed has nothing left to hold
     * back, so asking whether it failed costs the app nothing; one that is not committed is left alone.
     */
    void settle() {
        try {
            if (writer != null && isCommitted()) {
                writer.flush();
            }
        } catch (RuntimeException | LinkageError fault) {
            Turn.stopWatching(fault);
        }
    }

    private void keep(byte[] bytes, int off, int n) {
        if (turn.answering()) {
            turn.deliver(bytes, off, n, getContentType());
        }
    }

    private final class Output extends ServletOutputStream {
        private final ServletOutputStream delegate;

        Output(ServletOutputStream delegate) {
            this.delegate = delegate;
        }

        @Override
        public void write(int b) throws IOException {
            write(new byte[] {(byte) b}, 0, 1);
        }

        @Override
        public void write(byte[] bytes, int off, int len) throws IOException {
            try {
                delegate.write(bytes, off, len);
            } catch (IOException gone) {
                turn.abort();
                throw gone;
            }
            keep(bytes, off, len);
        }

        @Override
        public void flush() throws IOException {
            delegate.flush();
        }

        @Override
        public void close() throws IOException {
            delegate.close();
        }

        @Override
        public boolean isReady() {
            return delegate.isReady();
        }

        @Override
        public void setWriteListener(WriteListener listener) {
            delegate.setWriteListener(listener);
        }
    }

    private final class Copy extends Writer {
        private final PrintWriter delegate;

        Copy(PrintWriter delegate) {
            super(delegate);
            this.delegate = delegate;
        }

        @Override
        public void write(char[] chars, int off, int len) {
            delegate.write(chars, off, len);
            if (turn.answering()) {
                kept(new String(chars, off, len));
            }
        }

        @Override
        public void write(String text, int off, int len) {
            delegate.write(text, off, len);
            if (turn.answering()) {
                kept(text.substring(off, off + len));
            }
        }

        private void kept(String text) {
            byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
            keep(bytes, 0, bytes.length);
        }

        @Override
        public void flush() throws IOException {
            delegate.flush();
            if (delegate.checkError()) {
                turn.abort();
            }
        }

        @Override
        public void close() throws IOException {
            delegate.close();
        }
    }
}
