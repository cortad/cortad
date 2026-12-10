package com.cortad;

import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.spring.CortadFilter;
import jakarta.servlet.FilterChain;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/**
 * Holds Cortad's cost on the app's path to its budget, measured against the same work done bare, so a
 * slower machine moves both sides. Runs with {@code -Dcortad.budgets}.
 */
class BudgetTest {
    /** The bare model call on the reference machine the budgets were set on. */
    private static final double REFERENCE_BARE_NANOS = 300;
    private static double scale = 1;
    private static final int ROUNDS = 9;
    private static final long ROUND_NANOS = 150_000_000L;
    private static volatile Object sink;

    private final HttpClient bare = new FakeClient(Model.ANSWER, "application/json");
    private HttpClient watched;

    @BeforeEach
    void start() throws Exception {
        Assumptions.assumeTrue(System.getProperty("cortad.budgets") != null,
                "set -Dcortad.budgets to measure");
        Sink.on();
        Config.environment = java.util.Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", "http://127.0.0.1:9")::get;
        Config.reset();
        watched = Cortad.watch(bare);
        Assumptions.assumeTrue(Config.on());
    }

    @AfterEach
    void stop() {
        Config.reset();
        Config.environment = System::getenv;
    }

    @Test
    void theCostCortadAddsStaysWithinItsBudgets() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/health");
        MockHttpServletResponse response = new MockHttpServletResponse();
        FilterChain nothing = (req, res) -> sink = req;
        CortadFilter filter = new CortadFilter();
        HttpRequest search = HttpRequest.newBuilder(URI.create("https://search.local/q")).build();
        HttpRequest question = HttpRequest.newBuilder(URI.create("https://api.openai.com/v1/chat/completions"))
                .POST(BodyPublishers.ofString(Requests.QUESTION)).build();

        List<String> report = new ArrayList<>();
        // A slower machine, such as a CI runner, scales the budgets by how much slower it does the bare
        // model call, as the other runtimes do.
        scale = Math.max(1, nanosPerOp(n -> repeat(n, () -> sink = bare.send(question, BodyHandlers.ofString()))) / REFERENCE_BARE_NANOS);
        report.add(String.format("Budgets scaled by %.2f on this machine.", scale));
        check(report, "an incoming request that calls no model", 400,
                n -> {
                    for (int i = 0; i < n; i++) {
                        filter.doFilter(request, response, nothing);
                    }
                },
                n -> {
                    for (int i = 0; i < n; i++) {
                        nothing.doFilter(request, response);
                    }
                });
        check(report, "an outbound request outside any request", 50,
                n -> send(watched, search, n), n -> send(bare, search, n));
        check(report, "an outbound request kept as a step", 500,
                n -> inTurns(n, 100, () -> sink = watched.send(search, BodyHandlers.discarding())),
                n -> inTurns(n, 100, () -> sink = bare.send(search, BodyHandlers.discarding())));
        check(report, "a model call, keeping its request and response", 1500,
                n -> inTurns(n, 1, () -> sink = watched.send(question, BodyHandlers.ofString())),
                n -> repeat(n, () -> sink = bare.send(question, BodyHandlers.ofString())));
        report.forEach(System.out::println);
    }

    private interface Work {
        void run() throws Exception;
    }

    private interface Loop {
        void run(int n) throws Exception;
    }

    private static void send(HttpClient client, HttpRequest request, int n) throws Exception {
        for (int i = 0; i < n; i++) {
            sink = client.send(request, BodyHandlers.discarding());
        }
    }

    private static void repeat(int n, Work work) throws Exception {
        for (int i = 0; i < n; i++) {
            work.run();
        }
    }

    /** Runs the work n times, each run of {@code per} inside one fresh turn that is let go, unsent. */
    private static void inTurns(int n, int per, Work work) throws Exception {
        for (int i = 0; i < n; i += per) {
            Turn turn = Turn.open();
            Turn.Scope scope = turn.enter();
            try {
                for (int j = 0; j < per; j++) {
                    work.run();
                }
            } finally {
                scope.close();
                turn.release();
            }
        }
    }

    private static void check(List<String> report, String name, double budgetNanos, Loop with, Loop without) throws Exception {
        double bareNanos = nanosPerOp(without);
        double added = nanosPerOp(with) - bareNanos;
        double budget = budgetNanos * scale;
        report.add(String.format("%s: %.0f ns added (%.0f bare)", name, added, bareNanos));
        assertTrue(added <= budget, String.format("%s adds %.0f ns, over its %.0f ns budget", name, added, budget));
    }

    /** The fastest of several rounds, so a pause on a busy machine counts for nothing. */
    private static double nanosPerOp(Loop loop) throws Exception {
        int n = 1000;
        long took = 0;
        while (took < ROUND_NANOS / 4) {
            long start = System.nanoTime();
            loop.run(n);
            took = System.nanoTime() - start;
            n *= 2;
        }
        n = (int) (n * (double) ROUND_NANOS / Math.max(took, 1) / 2);
        double best = Double.MAX_VALUE;
        for (int round = 0; round < ROUNDS; round++) {
            long start = System.nanoTime();
            loop.run(n);
            best = Math.min(best, (double) (System.nanoTime() - start) / n);
        }
        return best;
    }
}
