package com.cortad;

/** A model call as it crossed the network. Its lock guards every field after construction. */
final class Call {
    final Object lock = new Object();
    final String host;
    final String path;
    final long start;
    long first;
    long end;
    int status;
    String type = "";
    String encoding = "";
    final Buffer sent = new Buffer();
    final Buffer got = new Buffer();
    Problem failure;
    boolean done;
    boolean taken;
    /** The app closed the body before reading to its end; whether that cut it short is decided off its thread. */
    boolean closedEarly;

    Call(String host, String path, long start) {
        this.host = host;
        this.path = path;
        this.start = start;
    }

    /** Takes the bytes out for good; whatever arrives later is dropped. */
    Sealed seal() {
        synchronized (lock) {
            taken = true;
            return new Sealed(host, path, status, type, encoding, sent.take(), got.take(), start, first, end, failure, closedEarly);
        }
    }

    void release() {
        synchronized (lock) {
            taken = true;
            sent.take();
            got.take();
        }
    }

    record Sealed(String host, String path, int status, String type, String encoding, byte[] sent, byte[] got,
                  long start, long first, long end, Problem failure, boolean closedEarly) {}
}
