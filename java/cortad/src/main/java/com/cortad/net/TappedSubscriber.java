package com.cortad.net;

import com.cortad.Exchange;
import java.net.http.HttpResponse.BodySubscriber;
import java.nio.ByteBuffer;
import java.util.List;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;

/**
 * A response body that copies what arrives to the exchange before the app's own subscriber reads it,
 * and tells it when the app stopped reading before the end.
 */
final class TappedSubscriber<T> implements BodySubscriber<T> {
    private final BodySubscriber<T> delegate;
    private final Exchange exchange;

    TappedSubscriber(BodySubscriber<T> delegate, Exchange exchange) {
        this.delegate = delegate;
        this.exchange = exchange;
    }

    @Override
    public void onSubscribe(Flow.Subscription subscription) {
        delegate.onSubscribe(new Flow.Subscription() {
            @Override
            public void request(long n) {
                subscription.request(n);
            }

            @Override
            public void cancel() {
                exchange.closed();
                subscription.cancel();
            }
        });
    }

    @Override
    public void onNext(List<ByteBuffer> items) {
        items.forEach(exchange::received);
        delegate.onNext(items);
    }

    @Override
    public void onError(Throwable throwable) {
        exchange.aborted(throwable.getMessage());
        delegate.onError(throwable);
    }

    @Override
    public void onComplete() {
        exchange.ended();
        delegate.onComplete();
    }

    @Override
    public CompletionStage<T> getBody() {
        return delegate.getBody();
    }
}
