package com.cortad.spring;

import java.nio.ByteBuffer;
import org.springframework.core.io.buffer.DataBuffer;

/** Reads a {@link DataBuffer} without consuming it. */
final class Buffers {
    @FunctionalInterface
    interface Chunk {
        void accept(byte[] bytes, int off, int n);
    }

    private Buffers() {}

    static void each(DataBuffer buffer, Chunk chunk) {
        try (DataBuffer.ByteBufferIterator parts = buffer.readableByteBuffers()) {
            while (parts.hasNext()) {
                ByteBuffer part = parts.next();
                byte[] bytes = new byte[part.remaining()];
                part.duplicate().get(bytes);
                chunk.accept(bytes, 0, bytes.length);
            }
        }
    }
}
