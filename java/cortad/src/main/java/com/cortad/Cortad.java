package com.cortad;

import com.cortad.net.WatchedClient;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.AbstractExecutorService;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.List;

/**
 * Sends Cortad Deming the turns of an app's AI: each request the app serves that calls a model, every
 * model call made while answering it, the other requests made on the way, and what the person
 * received. Nothing is kept or sent until {@code CORTAD_API_KEY} is set, and nothing the app sends or
 * receives is changed.
 *
 * <p>Model calls are read back on Cortad's server, by the code the cortad npm package reads its own
 * with: the bytes that crossed the network leave the app masked, never parsed into an SDK's types.
 */
public final class Cortad {
    /** This package's release. */
    public static final String VERSION = "1.1.0";

    private Cortad() {}

    /**
     * Turns Cortad on now instead of at the first request, so a missing or wrong key is said at start.
     * It runs as often as it is called. Java has no hook that sees every HTTP client, so each client is
     * watched by the line in the README, and a Spring Boot app by adding the dependency.
     *
     * @return whether Cortad is on
     */
    public static boolean start() {
        return Config.on();
    }

    /**
     * Names the person the current turn answers, where the request does not carry them as Cortad reads
     * it, and lays traits (plain values such as plan, role or country) on that person's turns from here on.
     */
    public static void identify(String userId, Map<String, ?> traits) {
        identify(Turn.current(), userId, traits);
    }

    /** As {@link #identify(String, Map)} for a turn held by hand, where no thread carries it (reactive code). */
    public static void identify(Turn turn, String userId, Map<String, ?> traits) {
        if (userId == null || userId.isEmpty()) {
            return;
        }
        if (traits != null && !traits.isEmpty()) {
            Traits.keep(userId, traits);
        }
        Turn live = Turn.live(turn);
        if (live != null) {
            live.identify(userId);
        }
    }

    /** Names the conversation the current turn belongs to, where the request does not. */
    public static void conversation(String id) {
        conversation(Turn.current(), id);
    }

    /** As {@link #conversation(String)} for a turn held by hand. */
    public static void conversation(Turn turn, String id) {
        Turn live = Turn.live(turn);
        if (live != null && id != null && !id.isEmpty()) {
            live.conversation(id);
        }
    }

    /**
     * Masks these words anywhere in the current request's turn, at most 100 phrases of 200 characters each.
     * Outside a request it does nothing and warns once; mask the text yourself before the call. Each phrase
     * and each word of it goes as {@code [redacted:hidden]}, in any case, with or without CORTAD_MASK, and
     * the words stay in this process.
     *
     * <p>It reaches the model calls that join the request. A call that cannot join it, such as one made by
     * openai-java's asynchronous client or a Spring AI 2 stream, is a turn of its own without these words.
     * A word a streamed answer splits across two events is not found.
     */
    public static void hide(String... phrases) {
        hide(Turn.current(), phrases);
    }

    /** As {@link #hide(String...)} for a turn held by hand, where no thread carries it (reactive code). */
    public static void hide(Turn turn, String... phrases) {
        if (phrases == null || !Config.on()) {
            return;
        }
        if (turn == null) {
            Config.warn("hide outside", "hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.");
            return;
        }
        turn.hide(phrases);
    }

    /**
     * A client whose requests are watched: it delegates every call to {@code client} exactly once, as it
     * was given, and the response the app reads is the provider's, byte for byte.
     */
    public static HttpClient watch(HttpClient client) {
        return WatchedClient.of(client);
    }

    /** A builder whose clients are watched, for a library that takes the JDK's builder (LangChain4j). */
    public static HttpClient.Builder watch(HttpClient.Builder builder) {
        return WatchedClient.of(builder);
    }

    /** A task that runs as part of the current turn on whichever thread runs it. */
    public static Runnable carry(Runnable task) {
        return Turn.carry(task);
    }

    /** An executor whose tasks run as part of the turn of the thread that submitted them. */
    public static Executor carry(Executor executor) {
        return task -> executor.execute(Turn.carry(task));
    }

    /** An executor service whose tasks run as part of the turn of the thread that submitted them. */
    public static ExecutorService carry(ExecutorService service) {
        return new CarryingService(service);
    }

    /**
     * Sends every finished turn now. A server never needs it; a program that exits straight after its
     * last turn calls it first.
     *
     * @return false if Cortad is off or the turns had not all gone when the time was up
     */
    public static boolean flush(Duration within) {
        Wire wire = Config.wire();
        return wire != null && wire.flush(within);
    }

    private static final class CarryingService extends AbstractExecutorService {
        private final ExecutorService delegate;

        CarryingService(ExecutorService delegate) {
            this.delegate = delegate;
        }

        @Override
        public void execute(Runnable task) {
            delegate.execute(Turn.carry(task));
        }

        @Override
        public void shutdown() {
            delegate.shutdown();
        }

        @Override
        public List<Runnable> shutdownNow() {
            return delegate.shutdownNow();
        }

        @Override
        public boolean isShutdown() {
            return delegate.isShutdown();
        }

        @Override
        public boolean isTerminated() {
            return delegate.isTerminated();
        }

        @Override
        public boolean awaitTermination(long timeout, TimeUnit unit) throws InterruptedException {
            return delegate.awaitTermination(timeout, unit);
        }
    }
}
