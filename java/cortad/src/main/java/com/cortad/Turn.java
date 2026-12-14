package com.cortad;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * One request the app served, or one model call made outside any. The server adapters open it, hand
 * it what crosses and finish it; the clients' adapters find it through {@link Exchange}. It goes to
 * Cortad once the request has finished and so have its model calls, and a request that made no model
 * call is let go unsent.
 */
public final class Turn {
    static final int MOST_CALL = 4 << 20;
    static final int MOST_DELIVERED = 128 << 10;
    static final int MOST_BODY = 256 << 10;
    static final int MOST_CALLS = 64;
    static final int MOST_STEPS = 200;
    /** A turn closed with calls still running is sent this long after, with whatever they have. */
    static final long LATE_MILLIS = 30_000;
    /** A request that stays open (a long poll, a stream) has served one turn once its calls were quiet this long. */
    static final long QUIET_NANOS = 10_000_000_000L;

    private static final ThreadLocal<Turn> CURRENT = new ThreadLocal<>();

    private final Object lock = new Object();
    private final long start = System.currentTimeMillis();
    private String id = "";
    private long end;
    private String user = "";
    private String userSource = "";
    private String conversation = "";
    private String conversationSource = "";
    private String visit = "";
    private int status;
    private boolean aborted;
    private Problem failure;
    private final List<Call> calls = new ArrayList<>();
    private final List<Step> steps = new ArrayList<>();
    private int pending;
    private boolean closed;
    private boolean queued;
    private long lastNanos;
    private volatile boolean answering;
    private final Buffer delivered = new Buffer();
    private String deliveredType = "";
    private final Buffer body = new Buffer();
    /** What the app hid on the turn ({@link Cortad#hide}), held in this process alone. */
    private final Set<String> hidden = new LinkedHashSet<>();

    private Turn() {}

    /** A turn for a request about to be served, or null while Cortad is off. */
    public static Turn open() {
        return Config.on() && !Faults.stopped("incoming requests") ? new Turn() : null;
    }

    /** The turn this thread is serving, whether or not it can still take a call. */
    public static Turn current() {
        return CURRENT.get();
    }

    /** Makes this the turn of the calling thread until the scope closes, then restores the one before. */
    public Scope enter() {
        Turn before = CURRENT.get();
        CURRENT.set(this);
        return () -> {
            if (before == null) {
                CURRENT.remove();
            } else {
                CURRENT.set(before);
            }
        };
    }

    /** Runs on another thread as part of the turn of the thread that calls this. */
    static Runnable carry(Runnable task) {
        Turn turn = CURRENT.get();
        if (turn == null) {
            return task;
        }
        return () -> {
            Scope scope = turn.enter();
            try {
                task.run();
            } finally {
                scope.close();
            }
        };
    }

    static void forgetLocal() {
        CURRENT.remove();
    }

    /** Makes the turn the calling thread's, or clears it: for context propagation, which restores threads itself. */
    static void bind(Turn turn) {
        if (turn == null) {
            CURRENT.remove();
        } else {
            CURRENT.set(turn);
        }
    }

    /** A scope of a turn on a thread; closing it never throws. */
    @FunctionalInterface
    public interface Scope extends AutoCloseable {
        @Override
        void close();
    }

    /** The turn if it can still take another call: not sent, not full, not gone quiet. */
    static Turn live(Turn t) {
        if (t == null) {
            return null;
        }
        synchronized (t.lock) {
            boolean quietNow = t.pending == 0 && !t.calls.isEmpty() && System.nanoTime() - t.lastNanos > QUIET_NANOS;
            return t.queued || t.calls.size() >= MOST_CALLS || quietNow ? null : t;
        }
    }

    /** A model call made outside any request is a turn of its own. */
    static Turn alone() {
        Turn t = new Turn();
        t.closed = true;
        return t;
    }

    /** What the app read of the request body (JSON only), for the person and conversation ids. */
    public void body(byte[] bytes, int off, int n) {
        synchronized (lock) {
            if (!queued) {
                body.add(bytes, off, n, MOST_BODY);
            }
        }
    }

    /** What the app wrote to the person once its first model call began. */
    public void deliver(byte[] bytes, int off, int n, String type) {
        if (!answering) {
            return;
        }
        synchronized (lock) {
            if (!queued) {
                if (deliveredType.isEmpty() && type != null) {
                    deliveredType = type;
                }
                delivered.add(bytes, off, n, MOST_DELIVERED);
            }
        }
    }

    /** The content type the response ended with, for what was delivered while it had none. */
    public void deliveredType(String type) {
        synchronized (lock) {
            if (!queued && deliveredType.isEmpty() && type != null) {
                deliveredType = type;
            }
        }
    }

    /** Whether any model call has begun, so an adapter reads the request's ids only when they will be used. */
    public boolean called() {
        synchronized (lock) {
            return !calls.isEmpty();
        }
    }

    /** An adapter of a server failed in a way of its own: that part stops watching, the app goes on. */
    public static void stopWatching(Throwable fault) {
        Faults.stop("incoming requests", fault);
    }

    /** True while the app is writing what the person receives, so the adapter knows to copy it. */
    public boolean answering() {
        return answering;
    }

    /** The person could not be written to: they went away. */
    public void abort() {
        synchronized (lock) {
            aborted = true;
        }
    }

    void identify(String person) {
        synchronized (lock) {
            user = person;
            userSource = "app";
        }
    }

    void conversation(String id) {
        synchronized (lock) {
            conversation = id;
            conversationSource = "app";
        }
    }

    /**
     * Words to mask wherever they stand in the turn. Nothing added once it has been queued counts, as the
     * queued turn holds a copy of its words; that, and a phrase past the limits, warns once.
     */
    void hide(String... phrases) {
        boolean late;
        boolean fit;
        synchronized (lock) {
            late = queued;
            fit = late || Hidden.add(hidden, phrases);
        }
        if (late) {
            Config.warn("hide late", "hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.");
        } else if (!fit) {
            Config.warn("hide limits", "hide holds at most 100 phrases of 200 characters; the rest are not masked.");
        }
    }

    boolean begin(Call call) {
        synchronized (lock) {
            if (queued || calls.size() >= MOST_CALLS) {
                return false;
            }
            calls.add(call);
            pending++;
            answering = true;
            return true;
        }
    }

    void callEnded() {
        boolean ready;
        synchronized (lock) {
            pending--;
            lastNanos = System.nanoTime();
            if (end == 0) {
                end = System.currentTimeMillis();
            }
            ready = readyLocked();
        }
        if (ready) {
            send();
        }
    }

    void addStep(Step step) {
        synchronized (lock) {
            if (!queued && steps.size() < MOST_STEPS) {
                steps.add(step);
            }
        }
    }

    /**
     * The request has ended: how, and what it carried. A request that made no model call is let go.
     *
     * @param in what the request carried that names the person and the conversation; may be null when
     *     {@link #called()} was false
     * @param status the status it answered with, 0 when unknown
     * @param thrown what the app threw out of it, if anything
     */
    public void finish(Incoming in, int status, Throwable thrown) {
        try {
            synchronized (lock) {
                if (!calls.isEmpty() && in != null) {
                    this.status = status == 0 ? 200 : status;
                    if (thrown != null) {
                        failure = new Problem(thrown.getClass().getSimpleName(), "the request threw");
                    }
                    read(in);
                }
            }
        } catch (RuntimeException | LinkageError | StackOverflowError | OutOfMemoryError fault) {
            Faults.stop("incoming requests", fault);
        } finally {
            close();
        }
    }

    private void read(Incoming in) {
        Infer.Reading reading = Infer.read(in, body.take());
        if (user.isEmpty()) {
            user = reading.person().id();
            userSource = reading.person().source();
        }
        if (conversation.isEmpty()) {
            conversation = reading.conversation().id();
            conversationSource = reading.conversation().source();
        }
        visit = reading.visit();
    }

    /** Ends the turn: sent once its calls have ended, or {@link #LATE_MILLIS} after; a turn that called no model is let go. */
    void close() {
        boolean ready;
        boolean late;
        synchronized (lock) {
            if (closed) {
                return;
            }
            closed = true;
            end = System.currentTimeMillis();
            if (calls.isEmpty()) {
                queued = true;
                delivered.take();
                body.take();
                return;
            }
            ready = readyLocked();
            late = !ready && pending > 0;
        }
        if (ready) {
            send();
        } else if (late) {
            Later.after(LATE_MILLIS, this::sendLate);
        }
    }

    private void sendLate() {
        boolean send;
        synchronized (lock) {
            send = !queued;
            queued = true;
        }
        if (send) {
            send();
        }
    }

    private boolean readyLocked() {
        if (!closed || pending > 0 || queued) {
            return false;
        }
        queued = true;
        return true;
    }

    private void send() {
        Wire wire = Config.wire();
        if (wire == null) {
            release();
        } else {
            wire.push(this);
        }
    }

    /** Gives back every byte the turn held, unsent. */
    void release() {
        List<Call> held;
        synchronized (lock) {
            delivered.take();
            body.take();
            held = new ArrayList<>(calls);
        }
        held.forEach(Call::release);
    }

    /** Everything the turn holds, taken out for good: what the wire encodes. */
    Sealed seal() {
        synchronized (lock) {
            if (id.isEmpty()) {
                id = UUID.randomUUID().toString();
            }
            byte[] text = delivered.take();
            body.take();
            List<Call> held = new ArrayList<>(calls);
            return new Sealed(id, conversation, conversationSource, user, userSource, start, end, status, aborted, failure,
                    visit, List.copyOf(steps), deliveredType, text, held, List.copyOf(hidden));
        }
    }

    record Sealed(String id, String conversation, String conversationSource, String user, String userSource,
                  long start, long end, int status, boolean aborted, Problem failure, String visit,
                  List<Step> steps, String deliveredType, byte[] delivered, List<Call> calls, List<String> hidden) {}
}
