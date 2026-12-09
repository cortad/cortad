package com.cortad;

import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicLong;

/** Bytes kept up to a limit of their own and the process's; what does not fit is dropped. */
final class Buffer {
    /** Every buffer's bytes waiting to go, together. */
    static final long MOST_HELD = 64L << 20;
    private static final AtomicLong HELD = new AtomicLong();

    private byte[] bytes = new byte[0];
    private int length;

    static long held() {
        return HELD.get();
    }

    static void forget() {
        HELD.set(0);
    }

    void add(byte[] p, int off, int n, int most) {
        int room = admit(n, most);
        if (room > 0) {
            System.arraycopy(p, off, bytes, length, room);
            length += room;
        }
    }

    /** Keeps the chunk's remaining bytes; the chunk is left as it was for its owner. */
    void add(ByteBuffer chunk, int most) {
        int room = admit(chunk.remaining(), most);
        if (room > 0) {
            chunk.duplicate().get(bytes, length, room);
            length += room;
        }
    }

    /** How many of n bytes may be kept, with room made for them. */
    private int admit(int n, int most) {
        if (n <= 0) {
            return 0;
        }
        int room = most - length;
        if (room <= 0) {
            return 0;
        }
        n = Math.min(n, room);
        if (HELD.addAndGet(n) > MOST_HELD) {
            HELD.addAndGet(-n);
            return 0;
        }
        if (length + n > bytes.length) {
            bytes = Arrays.copyOf(bytes, Math.max(length + n, Math.min(most, Math.max(256, bytes.length * 2))));
        }
        return n;
    }

    /** The bytes so far, left in place. */
    byte[] peek() {
        return Arrays.copyOf(bytes, length);
    }

    /** Hands the bytes over and gives their room back. */
    byte[] take() {
        byte[] out = Arrays.copyOf(bytes, length);
        HELD.addAndGet(-length);
        bytes = new byte[0];
        length = 0;
        return out;
    }

}
