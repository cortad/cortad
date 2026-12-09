package com.cortad;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;

import java.nio.ByteBuffer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class BufferTest {
    @BeforeEach
    @AfterEach
    void forget() {
        Buffer.forget();
    }

    @Test
    void keepsUpToItsOwnLimitAndGivesItsRoomBack() {
        Buffer buffer = new Buffer();
        buffer.add(new byte[] {1, 2, 3, 4}, 0, 4, 6);
        buffer.add(new byte[] {5, 6, 7, 8}, 0, 4, 6);
        buffer.add(new byte[] {9}, 0, 1, 6);
        assertEquals(6, Buffer.held());
        assertArrayEquals(new byte[] {1, 2, 3, 4, 5, 6}, buffer.take());
        assertEquals(0, Buffer.held());
    }

    @Test
    void readsAByteBufferWithoutConsumingIt() {
        Buffer buffer = new Buffer();
        ByteBuffer chunk = ByteBuffer.wrap(new byte[] {1, 2, 3});
        buffer.add(chunk, 10);
        assertEquals(3, chunk.remaining());
        assertArrayEquals(new byte[] {1, 2, 3}, buffer.take());
    }

    @Test
    void stopsKeepingWhenTheProcessHoldsTooMuch() {
        Buffer first = new Buffer();
        byte[] block = new byte[4 << 20];
        for (int i = 0; i < 16; i++) {
            first.add(block, 0, block.length, Integer.MAX_VALUE);
        }
        assertEquals(Buffer.MOST_HELD, Buffer.held());
        Buffer second = new Buffer();
        second.add(new byte[] {1}, 0, 1, 10);
        assertEquals(0, second.take().length);
        assertEquals(Buffer.MOST_HELD, Buffer.held());
        first.take();
        assertEquals(0, Buffer.held());
    }
}
