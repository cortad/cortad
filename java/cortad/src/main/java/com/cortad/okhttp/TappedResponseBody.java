package com.cortad.okhttp;

import com.cortad.Exchange;
import java.io.IOException;
import okhttp3.MediaType;
import okhttp3.ResponseBody;
import okio.Buffer;
import okio.BufferedSource;
import okio.ForwardingSource;
import okio.Okio;
import okio.Source;

/** A response body that copies what the app reads to the exchange, and says when the app stopped before the end. */
final class TappedResponseBody extends ResponseBody {
    private final ResponseBody delegate;
    private final BufferedSource source;

    TappedResponseBody(ResponseBody delegate, Exchange exchange) {
        this.delegate = delegate;
        this.source = Okio.buffer(new Tap(delegate.source(), exchange));
    }

    @Override
    public MediaType contentType() {
        return delegate.contentType();
    }

    @Override
    public long contentLength() {
        return delegate.contentLength();
    }

    @Override
    public BufferedSource source() {
        return source;
    }

    private static final class Tap extends ForwardingSource {
        private final Exchange exchange;

        Tap(Source delegate, Exchange exchange) {
            super(delegate);
            this.exchange = exchange;
        }

        @Override
        public long read(Buffer sink, long byteCount) throws IOException {
            long before = sink.size();
            long n;
            try {
                n = super.read(sink, byteCount);
            } catch (IOException e) {
                exchange.aborted(e.getMessage());
                throw e;
            }
            if (n > 0) {
                Buffer copy = new Buffer();
                sink.copyTo(copy, before, n);
                byte[] bytes = copy.readByteArray();
                exchange.received(bytes, 0, bytes.length);
            } else if (n < 0) {
                exchange.ended();
            }
            return n;
        }

        @Override
        public void close() throws IOException {
            exchange.closed();
            super.close();
        }
    }
}
