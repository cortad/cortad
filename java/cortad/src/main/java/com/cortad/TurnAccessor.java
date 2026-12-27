package com.cortad;

import io.micrometer.context.ThreadLocalAccessor;

/**
 * Lets Micrometer's context propagation, which Spring AI, Reactor and Spring's executors use to carry
 * a request's context to the threads that do its work, carry the turn too. Registered through
 * {@code META-INF/services}; it loads only where context propagation is present.
 */
public final class TurnAccessor implements ThreadLocalAccessor<Turn> {
    @Override
    public Object key() {
        return Turn.class.getName();
    }

    @Override
    public Turn getValue() {
        return Turn.current();
    }

    @Override
    public void setValue(Turn value) {
        Turn.bind(value);
    }

    @Override
    public void setValue() {
        Turn.bind(null);
    }
}
