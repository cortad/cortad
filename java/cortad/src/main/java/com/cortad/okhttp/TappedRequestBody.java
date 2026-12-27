package com.cortad.okhttp;

import com.cortad.Exchange;
import java.io.IOException;
import okhttp3.MediaType;
import okhttp3.RequestBody;
import okio.Buffer;
import okio.BufferedSink;
import okio.ForwardingSink;
import okio.Okio;

/** A request body that copies what it writes to the exchange; what the client sends is the app's own. */
final class TappedRequestBody extends RequestBody {
    private final RequestBody delegate;
    private final Exchange exchange;

    TappedRequestBody(RequestBody delegate, Exchange exchange) {
        this.delegate = delegate;
        this.exchange = exchange;
    }

    @Override
    public MediaType contentType() {
        return delegate.contentType();
    }

    @Override
    public long contentLength() throws IOException {
        return delegate.contentLength();
    }

    @Override
    public boolean isOneShot() {
        return delegate.isOneShot();
    }

    @Override
    public boolean isDuplex() {
        return delegate.isDuplex();
    }

    @Override
    public void writeTo(BufferedSink sink) throws IOException {
        exchange.resent();
        BufferedSink tee = Okio.buffer(new ForwardingSink(sink) {
            @Override
            public void write(Buffer source, long byteCount) throws IOException {
                Buffer copy = new Buffer();
                source.copyTo(copy, 0, byteCount);
                byte[] bytes = copy.readByteArray();
                exchange.sent(bytes, 0, bytes.length);
                super.write(source, byteCount);
            }
        });
        delegate.writeTo(tee);
        tee.emit();
    }
}
