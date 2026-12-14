package com.cortad;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.zip.GZIPOutputStream;

/**
 * The way out of the app: finished turns wait in a bounded queue and a thread of Cortad's own masks,
 * encodes, gzips, signs and posts them in batches. No request waits for it, and a refusal or an
 * outage costs the app nothing but the turns dropped.
 */
final class Wire {
    static final int BATCH_TURNS = 50;
    static final int BATCH_BYTES = 8 << 20;
    static final int MOST_QUEUED = 10_000;
    static final int ATTEMPTS = 5;
    static final long MOST_BACKOFF_MILLIS = 60_000;

    /** How long a finished turn waits for others to go with it; a test shortens it. */
    static volatile long idleMillis = 1000;
    /** The first wait after a refusal that can be tried again, doubled after each; a test shortens it. */
    static volatile long backoffMillis = 1000;
    /** How a turn is read into its wire form; a test swaps it to make that fail. */
    static volatile Reader reader = Encoder::raw;

    interface Reader {
        String read(Turn turn, String release, String key, boolean health);
    }

    private enum Outcome { SENT, RETRY, DROP }

    private static final HttpClient SENDER = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(10))
            .build();

    private final String endpoint;
    private final String key;
    private final String release;
    /** The header CORTAD_USER_HEADER names, empty when it names none. */
    final String userHeader;
    /** Whether CORTAD_MASK asked for health masking. */
    private final boolean health;

    private final Object lock = new Object();
    private final Deque<Turn> queue = new ArrayDeque<>();
    /** Turns already read into the wire's form, as UTF-8: a retry sends these again, the turns' bytes being gone. */
    private final Deque<byte[]> ready = new ArrayDeque<>();
    /** Turns taken off the queue and being read, which a flush must still wait for. */
    private int encoding;
    private int dropped;
    private boolean awake;
    private boolean flushing;
    private boolean started;
    private boolean discarded;

    Wire(String endpoint, String key, String release, String userHeader, boolean health) {
        this.endpoint = endpoint;
        this.key = key;
        this.release = release;
        this.userHeader = userHeader;
        this.health = health;
    }

    void push(Turn turn) {
        synchronized (lock) {
            queue.addLast(turn);
            while (queue.size() > MOST_QUEUED) {
                queue.pollFirst().release();
                dropped++;
            }
            wake();
        }
    }

    /** Sends every finished turn now and returns once they have gone or the time is up. */
    boolean flush(Duration within) {
        long deadline = System.nanoTime() + within.toNanos();
        synchronized (lock) {
            flushing = true;
            wake();
            try {
                while (!queue.isEmpty() || encoding > 0 || !ready.isEmpty()) {
                    long left = deadline - System.nanoTime();
                    if (left <= 0) {
                        return false;
                    }
                    lock.wait(Math.max(1, left / 1_000_000));
                }
                return true;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            } finally {
                flushing = false;
            }
        }
    }

    /** Lets go of everything waiting, unsent; for tests. */
    void discard() {
        synchronized (lock) {
            discarded = true;
            queue.forEach(Turn::release);
            queue.clear();
            ready.clear();
            wake();
        }
    }

    private void wake() {
        awake = true;
        if (!started) {
            started = true;
            Thread thread = new Thread(this::run, "cortad-wire");
            thread.setDaemon(true);
            thread.start();
        }
        lock.notifyAll();
    }

    private void run() {
        long backoff = 0;
        int failures = 0;
        try {
            while (awaitWork(backoff)) {
                backoff = 0;
                for (int n = portion(); n > 0; n = portion()) {
                    Outcome outcome = deliver(n);
                    if (outcome == Outcome.RETRY && ++failures < ATTEMPTS) {
                        backoff = Math.min(MOST_BACKOFF_MILLIS, (1L << (failures - 1)) * backoffMillis);
                        break;
                    }
                    finished(n, outcome);
                    failures = 0;
                }
                synchronized (lock) {
                    awake = backoff > 0 || !queue.isEmpty();
                    lock.notifyAll();
                }
            }
        } finally {
            synchronized (lock) {
                started = false;
            }
        }
    }

    /** Waits for a turn, then for the quiet that lets others go with it; a flush ends that wait, a backoff does not. */
    private boolean awaitWork(long backoff) {
        synchronized (lock) {
            try {
                while (!awake && !discarded) {
                    lock.wait();
                }
                awake = false;
                long until = System.nanoTime() + Math.max(idleMillis, backoff) * 1_000_000;
                while (!discarded && (backoff > 0 || !flushing) && System.nanoTime() < until) {
                    lock.wait(Math.max(1, (until - System.nanoTime()) / 1_000_000));
                }
                return !discarded;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
    }

    /** How many of the turns ready go in the next delivery, reading more off the queue first; 0 when none wait. */
    private int portion() {
        while (readNext()) {
            // each turn read is held as bytes of its own until it has gone
        }
        synchronized (lock) {
            int n = 0;
            long size = 0;
            for (byte[] raw : ready) {
                if (n == BATCH_TURNS || (n > 0 && size + raw.length > BATCH_BYTES)) {
                    break;
                }
                size += raw.length;
                n++;
            }
            if (n == 0) {
                lock.notifyAll();
            }
            return n;
        }
    }

    /** Reads one more turn off the queue unless a delivery is already full: turns wait in the queue as bytes, not as text. */
    private boolean readNext() {
        Turn turn;
        synchronized (lock) {
            if (queue.isEmpty() || ready.size() >= BATCH_TURNS || readyBytes() >= BATCH_BYTES) {
                return false;
            }
            turn = queue.pollFirst();
            encoding++;
        }
        byte[] raw = null;
        try {
            raw = reader.read(turn, release, key, health).getBytes(StandardCharsets.UTF_8);
        } catch (Throwable fault) {
            Config.warn("encoding", "Deming could not read one turn (" + fault + "); it was dropped, not sent.");
            turn.release();
        }
        synchronized (lock) {
            encoding--;
            if (raw == null) {
                dropped++;
            } else if (raw.length > 0) {
                ready.addLast(raw);
            }
            lock.notifyAll();
        }
        return true;
    }

    /** The size of the turns read and waiting to go. */
    long readyBytes() {
        synchronized (lock) {
            long size = 0;
            for (byte[] raw : ready) {
                size += raw.length;
            }
            return size;
        }
    }

    /** The first n turns ready are done with: sent, or dropped and counted. */
    private void finished(int n, Outcome outcome) {
        synchronized (lock) {
            for (int i = 0; i < n; i++) {
                ready.pollFirst();
            }
            if (outcome == Outcome.DROP || outcome == Outcome.RETRY) {
                dropped += n;
            }
            lock.notifyAll();
        }
    }

    /** A delivery that fails in a way of Cortad's own drops its turns and leaves the thread running. */
    private Outcome deliver(int n) {
        try {
            return post(n);
        } catch (Throwable fault) {
            Config.warn("sending", "Deming could not send some turns (" + fault + "); they were dropped, not sent.");
            return Outcome.DROP;
        }
    }

    private Outcome post(int n) {
        List<byte[]> raws;
        int reported;
        synchronized (lock) {
            raws = ready.stream().limit(n).toList();
            reported = dropped;
        }
        byte[] head = ("{\"sdk\":\"cortad-java/" + Cortad.VERSION + "\",\"release\":"
                + (release.isEmpty() ? "null" : Json.write(release)) + ",\"dropped\":" + reported
                + ",\"turns\":[],\"signals\":[],\"raw\":[").getBytes(StandardCharsets.UTF_8);
        long unpacked = head.length + 2 + raws.size() - 1 + raws.stream().mapToLong(raw -> raw.length).sum();
        if (unpacked > Decode.MOST_INFLATED) {
            return Outcome.DROP;
        }
        byte[] zipped = gzip(head, raws);
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(endpoint))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .header("Content-Encoding", "gzip")
                .POST(HttpRequest.BodyPublishers.ofByteArray(zipped));
        Signing.headers(key, zipped).forEach(request::header);
        try {
            return outcome(SENDER.send(request.build(), HttpResponse.BodyHandlers.discarding()).statusCode(), reported);
        } catch (IOException e) {
            return Outcome.RETRY;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Outcome.RETRY;
        }
    }

    private Outcome outcome(int status, int reported) {
        if (status < 300) {
            synchronized (lock) {
                dropped -= reported;
            }
            return Outcome.SENT;
        }
        if (status == 401 || status == 403) {
            Config.refuse("the API key was refused, so Deming is off until the app restarts with a valid CORTAD_API_KEY.");
            Config.turnOff(this);
            discard();
            return Outcome.DROP;
        }
        return status == 429 || status >= 500 ? Outcome.RETRY : Outcome.DROP;
    }

    private static byte[] gzip(byte[] head, List<byte[]> raws) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(1024);
        try (GZIPOutputStream z = new GZIPOutputStream(out)) {
            z.write(head);
            for (int i = 0; i < raws.size(); i++) {
                if (i > 0) {
                    z.write(',');
                }
                z.write(raws.get(i));
            }
            z.write("]}".getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new IllegalStateException("gzip to memory cannot fail", e);
        }
        return out.toByteArray();
    }
}
