package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Sink.Doc;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.PrintStream;
import java.net.ConnectException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.HexFormat;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class RuntimeTest {
    private Sink sink;
    private Model model;

    @BeforeEach
    void start() throws Exception {
        sink = Sink.on();
        model = new Model();
    }

    @AfterEach
    void stop() {
        model.close();
        sink.close();
    }

    private static String digest(String user) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(("cortad:user:" + user).getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    void withoutAKeyNothingIsKeptOrSent() throws Exception {
        Config.reset();
        Config.environment = name -> null;
        HttpClient client = Requests.client();
        Requests.serving(null, 200, turn -> assertEquals(Model.ANSWER, Requests.ask(client, model.url(), Requests.QUESTION)));
        assertNull(Config.wire());
        assertEquals(0, Buffer.held());
    }

    @Test
    void aCallOnAModelsPathThatIsNoModelsIsAStepAndItsBodyStaysWithEveryPathMasked() throws Exception {
        HttpClient client = Requests.client();
        Requests.Body notify = turn -> client.send(HttpRequest.newBuilder(URI.create(model.url() + "/api/v10/channels/1234/messages"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString("{\"content\":\"Your order shipped, Ana.\"}")).build(), BodyHandlers.discarding());
        Requests.serving(null, 200, notify);
        Requests.serving(null, 200, turn -> {
            notify.run(turn);
            Requests.ask(client, model.url() + "/u/ana@example.com", Requests.QUESTION);
        });

        Doc turn = sink.wait(1).get(0);
        Thread.sleep(50);
        assertEquals(1, sink.turns().size());
        assertEquals("/api/v10/channels/1234/messages", turn.at("steps").at(0).text("path"));
        assertEquals("POST", turn.at("steps").at(0).text("method"));
        assertEquals("/u/[redacted:email]/v1/chat/completions", turn.at("calls").at(0).text("path"));
        assertFalse(sink.turns().toString().contains("Ana"));
    }

    @Test
    void aServedRequestIsOneTurnWithWhoAskedAndWhatTheyReceived() throws Exception {
        HttpClient client = Requests.client();
        Incoming incoming = new Incoming("user-7", null, "theme=dark; cortad_visit=0f0e0d0c-aaaa", null, null, "/api/ask");
        Requests.serving(incoming, 200, turn -> {
            byte[] asked = "{\"conversationId\":\"conv-12345\",\"message\":\"hi\"}".getBytes(StandardCharsets.UTF_8);
            turn.body(asked, 0, asked.length);
            HttpRequest search = HttpRequest.newBuilder(URI.create(model.url() + "/search?q=claim")).build();
            client.send(search, BodyHandlers.discarding());
            String question = Requests.QUESTION.replace("Is my claim open?", "Is my claim open? Write to ana@example.com");
            Requests.ask(client, model.url(), question);
            byte[] answer = "Your claim is open.".getBytes(StandardCharsets.UTF_8);
            turn.deliver(answer, 0, answer.length, "text/plain; charset=utf-8");
        });

        Doc turn = sink.wait(1).get(0);
        assertEquals(digest("user-7"), turn.text("user"));
        assertEquals("header", turn.text("user_source"));
        assertEquals("conv-12345", turn.text("conversation"));
        assertEquals("request", turn.text("conversation_source"));
        assertEquals("0f0e0d0c-aaaa", turn.text("visit"));
        assertEquals(200, turn.number("status"));
        assertEquals("Your claim is open.", turn.at("delivered").text("text"));
        assertTrue(turn.at("delivered").text("type").startsWith("text/plain"));
        assertEquals(1, turn.at("steps").items().size());
        assertEquals("/search", turn.at("steps").at(0).text("path"));
        assertEquals("GET", turn.at("steps").at(0).text("method"));
        assertEquals(200, turn.at("steps").at(0).number("status"));
        assertEquals(1, turn.at("calls").items().size());
        Doc call = turn.at("calls").at(0);
        assertEquals("/v1/chat/completions", call.text("path"));
        assertEquals(200, call.number("status"));
        assertTrue(call.text("type").startsWith("application/json"));
        assertTrue(call.text("sent").contains("[redacted:email]"));
        assertFalse(call.text("sent").contains("ana@example.com"));
        assertTrue(call.text("sent").contains("\"role\":\"system\""));
        assertTrue(call.text("got").contains("\"content\":\"Your claim is open.\""));
        assertTrue(call.text("got").contains("\"id\":\"c1\""));
        assertTrue(call.number("start") > 0 && call.number("end") >= call.number("start"));
    }

    @Test
    void aRequestThatMadeNoModelCallIsLetGoNeverSent() throws Exception {
        HttpClient client = Requests.client();
        Requests.serving(new Incoming("user-7", null, null, null, null, "/health"), 200, turn ->
                client.send(HttpRequest.newBuilder(URI.create(model.url() + "/search")).build(), BodyHandlers.discarding()));
        Thread.sleep(100);
        Cortad.flush(Duration.ofSeconds(1));
        assertEquals(0, sink.turns().size());
        assertEquals(0, sink.posts.get());
    }

    @Test
    void wholeAndStreamedCallsOfOneRequestAreOneTurnAndTwoRequestsAreTwo() throws Exception {
        HttpClient client = Requests.client();
        for (int i = 0; i < 2; i++) {
            Requests.serving(new Incoming(null, null, null, null, null, "/chat"), 200, turn -> {
                Requests.ask(client, model.url(), Requests.QUESTION);
                String streamed = Requests.ask(client, model.url(), Requests.STREAMED);
                assertTrue(streamed.endsWith("data: [DONE]\n\n"));
            });
        }
        List<Doc> turns = sink.wait(2);
        for (Doc turn : turns) {
            assertEquals(2, turn.at("calls").items().size());
            Doc streamed = turn.at("calls").at(1);
            assertTrue(streamed.text("type").contains("event-stream"));
            assertTrue(streamed.number("first") > 0);
            assertFalse(streamed.at("error").present());
            assertTrue(streamed.text("got").contains("[DONE]"));
        }
        assertNotEquals(turns.get(0).text("id"), turns.get(1).text("id"));
    }

    @Test
    void aCallOutsideAnyRequestIsATurnOfItsOwn() throws Exception {
        HttpClient client = Requests.client();
        Requests.ask(client, model.url(), Requests.QUESTION);
        client.send(HttpRequest.newBuilder(URI.create(model.url() + "/search")).build(), BodyHandlers.discarding());
        List<Doc> turns = sink.wait(1);
        Thread.sleep(50);
        assertEquals(1, turns.size());
        assertEquals(1, turns.get(0).at("calls").items().size());
        assertFalse(turns.get(0).at("steps").present());
    }

    @Test
    void theBytesThatCrossAreTheAppsOwn() throws Exception {
        HttpClient client = Requests.client();
        String sent = "{\"model\":\"m\",\"messages\":[{\"role\":\"user\",\"content\":\"café ☃\"}]}";
        byte[] bytes = sent.getBytes(StandardCharsets.UTF_8);
        for (boolean zipped : new boolean[] {false, true}) {
            for (HttpRequest.BodyPublisher body : List.of(
                    BodyPublishers.ofString(sent),
                    BodyPublishers.ofInputStream(() -> new ByteArrayInputStream(bytes)))) {
                HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(model.url() + "/v1/chat/completions")).POST(body);
                if (zipped) {
                    request.header("Accept-Encoding", "gzip");
                }
                HttpResponse<byte[]> response = client.send(request.build(), BodyHandlers.ofByteArray());
                byte[] got = zipped ? new java.util.zip.GZIPInputStream(new ByteArrayInputStream(response.body())).readAllBytes() : response.body();
                assertEquals(Model.ANSWER, new String(got, StandardCharsets.UTF_8));
            }
        }
        assertEquals(List.of(sent, sent, sent, sent), model.received);
        for (Doc turn : sink.wait(4)) {
            Doc call = turn.at("calls").at(0);
            assertTrue(call.text("got").contains("Your claim is open."), call.text("got"));
            assertTrue(call.text("sent").contains("café ☃"));
        }
    }

    @Test
    void aStreamClosedEarlyIsCutAndOneClosedAtItsEndIsNot() throws Exception {
        HttpClient client = Requests.client();
        for (boolean cut : new boolean[] {true, false}) {
            String url = model.url() + "/v1/chat/completions" + (cut ? "?cut=1" : "");
            HttpRequest request = HttpRequest.newBuilder(URI.create(url)).POST(BodyPublishers.ofString(Requests.STREAMED)).build();
            try (InputStream body = client.send(request, BodyHandlers.ofInputStream()).body()) {
                if (cut) {
                    body.read(new byte[64]);
                } else {
                    body.readAllBytes();
                }
            }
        }
        List<Doc> turns = sink.wait(2);
        Doc cutCall = turns.stream().map(t -> t.at("calls").at(0)).filter(c -> c.at("error").present()).findFirst().orElseThrow();
        assertEquals("AbortError", cutCall.at("error").text("name"));
        assertEquals(1, turns.stream().filter(t -> !t.at("calls").at(0).at("error").present()).count());
    }

    @Test
    void anErrorOfTheAppsOwnIsTheSameErrorAndTheCallSaysSo() throws Exception {
        HttpClient client = Requests.client();
        HttpRequest request = Requests.chat("http://127.0.0.1:1", Requests.QUESTION);
        ConnectException watched = assertThrows(ConnectException.class, () -> client.send(request, BodyHandlers.ofString()));
        ConnectException bare = assertThrows(ConnectException.class, () -> HttpClient.newHttpClient().send(request, BodyHandlers.ofString()));
        assertEquals(bare.getClass(), watched.getClass());
        Doc call = sink.wait(1).get(0).at("calls").at(0);
        assertEquals("ConnectException", call.at("error").text("name"));
    }

    @Test
    void manyRequestsAtOnceAreEachTheirOwnTurn() throws Exception {
        HttpClient client = Requests.client();
        ExecutorService pool = Executors.newFixedThreadPool(16);
        for (int i = 0; i < 50; i++) {
            int n = i;
            pool.submit(() -> {
                Requests.serving(new Incoming("u" + n, null, null, null, null, "/chat"), 200, turn ->
                        Requests.ask(client, model.url(), Requests.QUESTION.replace("Is my claim open?", "n" + n)));
                return null;
            });
        }
        pool.shutdown();
        assertTrue(pool.awaitTermination(30, TimeUnit.SECONDS));
        Set<String> seen = new HashSet<>();
        for (Doc turn : sink.wait(50)) {
            assertEquals(1, turn.at("calls").items().size());
            assertTrue(seen.add(turn.text("id")));
        }
    }

    @Test
    void identifyNamesThePersonAndLaysTheirTraits() throws Exception {
        HttpClient client = Requests.client();
        Requests.serving(new Incoming("someone-else", null, null, null, null, "/chat"), 200, turn -> {
            Cortad.identify("member-42", Map.of("plan", "pro", "email", "ana@example.com"));
            Cortad.conversation("case-7");
            Requests.ask(client, model.url(), Requests.QUESTION);
        });
        Doc turn = sink.wait(1).get(0);
        assertEquals(digest("member-42"), turn.text("user"));
        assertEquals("app", turn.text("user_source"));
        assertEquals("case-7", turn.text("conversation"));
        assertEquals("app", turn.text("conversation_source"));
        assertEquals("pro", turn.at("properties").text("plan"));
        assertEquals("[redacted:email]", turn.at("properties").text("email"));
    }

    @Test
    void workHandedToAnotherThreadJoinsTheTurnOnlyThroughCarry() throws Exception {
        HttpClient client = Requests.client();
        ExecutorService pool = Executors.newSingleThreadExecutor();
        Requests.serving(new Incoming(null, null, null, null, null, "/chat"), 200, turn -> {
            Cortad.carry(pool).submit(() -> Requests.ask(client, model.url(), Requests.QUESTION)).get();
            pool.submit(() -> Requests.ask(client, model.url(), Requests.QUESTION)).get();
        });
        pool.shutdown();
        List<Doc> turns = sink.wait(2);
        assertEquals(2, turns.size());
        assertEquals(1, turns.stream().filter(t -> t.at("status").present()).count());
    }

    @Test
    void aHeaderTheAppSendsNeverLeaves() throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(model.url() + "/v1/chat/completions"))
                .header("Authorization", "Bearer sk-live-abcdefghijklmnop1234")
                .header("X-Api-Key", "tenant-secret-0123456789")
                .POST(BodyPublishers.ofString(Requests.QUESTION)).build();
        Requests.client().send(request, BodyHandlers.ofString());
        sink.wait(1);
        String sent = sink.batches().toString();
        assertFalse(sent.contains("sk-live") || sent.contains("tenant-secret") || sent.contains("redacted:auth"), sent);
    }

    @Test
    void aFaultInsideCortadStopsThatPartWatchingAndTheAppGoesOn() throws Exception {
        PrintStream stderr = System.err;
        ByteArrayOutputStream said = new ByteArrayOutputStream();
        System.setErr(new PrintStream(said, true));
        try {
            assertNull(Exchange.begin("POST", "h", null));
            assertNull(Exchange.begin("POST", "h", null));
        } finally {
            System.setErr(stderr);
        }
        assertEquals(1, said.toString().split("could not watch", -1).length - 1, said.toString());
        assertEquals(Model.ANSWER, Requests.ask(Requests.client(), model.url(), Requests.QUESTION));
        Thread.sleep(100);
        assertEquals(0, sink.turns().size());
    }

    @Test
    void theResponseNamesTheRequestTheAppMade() throws Exception {
        HttpClient client = Requests.client();
        HttpRequest request = Requests.chat(model.url(), Requests.QUESTION);
        HttpResponse<String> response = client.send(request, BodyHandlers.ofString());
        assertEquals(request, response.request());
        assertEquals(request.uri(), response.uri());
        assertEquals(request.headers(), response.request().headers());
        assertEquals(request.bodyPublisher().get().contentLength(), response.request().bodyPublisher().get().contentLength());
    }

    @Test
    void requestsOnVirtualThreadsAreEachTheirOwnTurn() throws Exception {
        Assumptions.assumeTrue(Runtime.version().feature() >= 21, "virtual threads are standard from Java 21");
        HttpClient client = Requests.client();
        ExecutorService virtual = (ExecutorService) Executors.class.getMethod("newVirtualThreadPerTaskExecutor").invoke(null);
        for (int i = 0; i < 50; i++) {
            int n = i;
            virtual.submit(() -> {
                Requests.serving(new Incoming("v" + n, null, null, null, null, "/chat"), 200, turn ->
                        Requests.ask(client, model.url(), Requests.QUESTION.replace("Is my claim open?", "v" + n)));
                return null;
            });
        }
        virtual.shutdown();
        assertTrue(virtual.awaitTermination(30, TimeUnit.SECONDS));
        Set<String> people = new HashSet<>();
        for (Doc turn : sink.wait(50)) {
            assertEquals(1, turn.at("calls").items().size());
            assertTrue(people.add(turn.text("user")));
        }
    }

    @Test
    void closingAWatchedClientClosesTheOneItWraps() throws Exception {
        Assumptions.assumeTrue(Runtime.version().feature() >= 21, "HttpClient is closeable from Java 21");
        HttpClient inner = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build();
        HttpClient watched = Cortad.watch(inner);
        assertEquals(HttpClient.Version.HTTP_1_1, watched.version());
        HttpClient.class.getMethod("close").invoke(watched);
        assertTrue((boolean) HttpClient.class.getMethod("isTerminated").invoke(inner));
    }

    @Test
    void aBuilderHandsOutWatchedClients() throws Exception {
        HttpClient client = Cortad.watch(HttpClient.newBuilder()).version(HttpClient.Version.HTTP_1_1).build();
        assertEquals(Model.ANSWER, Requests.ask(client, model.url(), Requests.QUESTION));
        assertEquals(1, sink.wait(1).get(0).at("calls").items().size());
    }

    @Test
    void aBusyCortadIsRetriedAndTheTurnArrivesOnce() throws Exception {
        sink.answers.clear();
        sink.answers.addAll(List.of(429, 202));
        Requests.ask(Requests.client(), model.url(), Requests.QUESTION);
        long deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
        while (sink.turns().isEmpty() && System.nanoTime() < deadline) {
            Thread.sleep(50);
        }
        assertEquals(1, sink.turns().size());
        assertEquals(2, sink.posts.get());
        assertTrue(sink.turns().get(0).at("calls").at(0).text("got").contains("Your claim is open."));
    }

    @Test
    void aKeySetAfterStartTurnsDemingOn() throws Exception {
        Map<String, String> env = new java.util.concurrent.ConcurrentHashMap<>(Map.of("CORTAD_URL", sink.url()));
        Config.reset();
        Config.environment = env::get;
        HttpClient client = Requests.client();
        Requests.ask(client, model.url(), Requests.QUESTION);
        env.put("CORTAD_API_KEY", Sink.KEY);
        Thread.sleep(1100);
        Requests.ask(client, model.url(), Requests.QUESTION);
        assertEquals(1, sink.wait(1).size());
    }

    @Test
    void aRefusedKeyTurnsDemingOffAndSaysSoOnce() throws Exception {
        sink.answers.clear();
        sink.answers.add(401);
        PrintStream stderr = System.err;
        ByteArrayOutputStream said = new ByteArrayOutputStream();
        System.setErr(new PrintStream(said, true));
        try {
            HttpClient client = Requests.client();
            for (int i = 0; i < 3; i++) {
                Requests.ask(client, model.url(), Requests.QUESTION);
                Cortad.flush(Duration.ofSeconds(2));
                Thread.sleep(50);
            }
        } finally {
            System.setErr(stderr);
        }
        assertEquals(1, said.toString().split("refused", -1).length - 1, said.toString());
        assertFalse(Config.on());
    }

    @Test
    void aKeyThatIsNotCortadsOrAnAddressThatIsNotCortadStaysOff() {
        List<Map<String, String>> wrong = List.of(
                Map.of("CORTAD_API_KEY", "sk-not-cortad-0123456789"),
                Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", "https://example.com"),
                Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", "http://cortad.com"),
                Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", "https://evil.com/cortad.com"),
                Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", "https://cortad.com@evil.com"),
                Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", "https://notcortad.com"));
        for (Map<String, String> env : wrong) {
            Config.reset();
            Config.environment = env::get;
            assertFalse(Config.on(), env.toString());
        }
        Config.reset();
        Config.environment = Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", "https://app.cortad.com")::get;
        assertTrue(Config.on());
        Config.reset();
        Config.environment = Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_DISABLED", "1")::get;
        assertFalse(Config.on());
    }
}
