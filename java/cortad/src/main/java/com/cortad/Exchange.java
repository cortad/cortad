package com.cortad;

import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * One outbound request while the app makes it. A model call keeps its request and response bytes as
 * they cross; any other request made inside a turn is kept as a step: method, host, path without
 * query, status, start and end, never a body, a header or a query string.
 *
 * <p>The adapters of each HTTP client drive it: {@link #begin} when the request starts, {@link #sent}
 * for each chunk written, {@link #responded} when the status arrives, {@link #received} for each chunk
 * read, then {@link #ended}, {@link #failed} or {@link #closed}. None of them ever throws.
 */
public final class Exchange {
    private static final String PART = "outbound requests";

    private final Turn turn;
    private final Call call;
    private final String method;
    private final String host;
    private final String path;
    private final long start = System.currentTimeMillis();
    private volatile int status;
    private final AtomicBoolean ended = new AtomicBoolean();

    private Exchange(Turn turn, Call call, String method, String host, String path) {
        this.turn = turn;
        this.call = call;
        this.method = method;
        this.host = host;
        this.path = path;
    }

    /**
     * Starts watching a request, or returns null when it is not to be watched: Cortad is off, or it is
     * no model call and no turn is open.
     *
     * @param inTurn the turn the request belongs to, or null for the turn of the calling thread
     * @param method the HTTP method
     * @param host the authority as the app wrote it, port included, without credentials
     * @param path the path without its query, as escaped on the wire
     */
    public static Exchange begin(Turn inTurn, String method, String host, String path) {
        if (Faults.stopped(PART) || !Config.on()) {
            return null;
        }
        try {
            boolean model = ModelPath.isModel(method, path, host);
            Turn turn = Turn.live(inTurn != null ? inTurn : Turn.current());
            if (turn == null) {
                if (!model) {
                    return null;
                }
                turn = Turn.alone();
            }
            if (!model) {
                return new Exchange(turn, null, method, host, path);
            }
            Call call = new Call(host, path, System.currentTimeMillis());
            return turn.begin(call) ? new Exchange(turn, call, method, host, path) : null;
        } catch (RuntimeException | LinkageError | StackOverflowError fault) {
            Faults.stop(PART, fault);
            return null;
        }
    }

    /** The turn of the calling thread, for an adapter that must hand it to another thread. */
    public static Exchange begin(String method, String host, String path) {
        return begin(null, method, host, path);
    }

    /** An adapter of a client failed in a way of its own: outbound requests stop being watched, the app goes on. */
    public static void stopWatching(Throwable fault) {
        Faults.stop(PART, fault);
    }

    /** True for a model call, whose bytes are kept; false for a step. */
    public boolean keepsBytes() {
        return call != null;
    }

    /** A chunk of the request body as it was written. */
    public void sent(byte[] bytes, int off, int n) {
        if (call == null) {
            return;
        }
        try {
            synchronized (call.lock) {
                if (!call.taken) {
                    call.sent.add(bytes, off, n, Turn.MOST_CALL);
                }
            }
        } catch (RuntimeException | LinkageError | StackOverflowError fault) {
            Faults.stop(PART, fault);
        }
    }

    /** A chunk of the request body as it was written; the buffer is left as it was. */
    public void sent(ByteBuffer chunk) {
        keep(chunk, true);
    }

    /** The request is being written again (a redirect, a retry): only the last attempt's body is kept. */
    public void resent() {
        if (call == null) {
            return;
        }
        synchronized (call.lock) {
            call.sent.take();
        }
    }

    /** The status line and the two headers of the response that are read. */
    public void responded(int code, String contentType, String contentEncoding) {
        status = code;
        if (call == null) {
            return;
        }
        synchronized (call.lock) {
            call.status = code;
            call.type = contentType == null ? "" : contentType;
            call.encoding = contentEncoding == null ? "" : contentEncoding;
        }
    }

    /** A chunk of the response body as the app received it. */
    public void received(byte[] bytes, int off, int n) {
        if (call == null) {
            return;
        }
        try {
            synchronized (call.lock) {
                if (n > 0 && call.first == 0) {
                    call.first = System.currentTimeMillis();
                }
                if (!call.taken) {
                    call.got.add(bytes, off, n, Turn.MOST_CALL);
                }
            }
        } catch (RuntimeException | LinkageError | StackOverflowError fault) {
            Faults.stop(PART, fault);
        }
    }

    /** A chunk of the response body as the app received it; the buffer is left as it was. */
    public void received(ByteBuffer chunk) {
        keep(chunk, false);
    }

    /** The response was read to its end. */
    public void ended() {
        finish(null);
    }

    /** The request or the response failed: the app saw an error. */
    public void failed(String name, String message) {
        finish(new Problem(name, message == null ? "" : message));
    }

    /** A response failed while it was being read, which the app sees as a stream cut short. */
    public void aborted(String message) {
        failed("AbortError", message);
    }

    /**
     * The app closed the response. An SDK stops reading at its stream's last event and a JSON decoder at
     * the value's end, so a body closed before its end was cut short only when what came holds no end of
     * its own: {@link Ending} decides that when the turn is read, never on the app's thread.
     */
    public void closed() {
        if (call != null) {
            synchronized (call.lock) {
                call.closedEarly = !call.done;
            }
        }
        finish(null);
    }

    private void finish(Problem problem) {
        try {
            long now = System.currentTimeMillis();
            if (call == null) {
                if (ended.compareAndSet(false, true)) {
                    turn.addStep(new Step(method, host, path, problem == null ? status : 0, start, now));
                }
                return;
            }
            synchronized (call.lock) {
                if (call.done) {
                    return;
                }
                if (problem != null && call.failure == null) {
                    call.failure = problem;
                }
                call.done = true;
                call.end = now;
            }
            turn.callEnded();
        } catch (RuntimeException | LinkageError | StackOverflowError fault) {
            Faults.stop(PART, fault);
        }
    }

    private void keep(ByteBuffer chunk, boolean request) {
        if (call == null) {
            return;
        }
        try {
            synchronized (call.lock) {
                if (!request && chunk.hasRemaining() && call.first == 0) {
                    call.first = System.currentTimeMillis();
                }
                if (!call.taken) {
                    (request ? call.sent : call.got).add(chunk, Turn.MOST_CALL);
                }
            }
        } catch (RuntimeException | LinkageError | StackOverflowError fault) {
            Faults.stop(PART, fault);
        }
    }
}
