package com.cortad.spring;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Model;
import com.cortad.Requests;
import com.cortad.Sink;
import com.cortad.Sink.Doc;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.Cookie;
import java.io.IOException;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockAsyncContext;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class ServletTest {
    private Sink sink;
    private Model model;
    private final HttpClient client = Requests.client();
    private final CortadFilter filter = new CortadFilter();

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

    private static MockHttpServletRequest json(String body) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/ask");
        request.setContentType("application/json");
        request.setContent(body.getBytes(StandardCharsets.UTF_8));
        return request;
    }

    private interface Handler {
        void handle(ServletRequest request, ServletResponse response) throws Exception;
    }

    private static FilterChain chain(Handler handler) {
        return (request, response) -> {
            try {
                handler.handle(request, response);
            } catch (IOException | RuntimeException | Error e) {
                throw e;
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        };
    }

    @Test
    void aRequestIsOneTurnWithWhoAskedWhatTheyReceivedAndHowItEnded() throws Exception {
        MockHttpServletRequest request = json("{\"conversationId\":\"conv-12345\",\"message\":\"Is my claim open?\"}");
        request.addHeader("X-User-Id", "user-7");
        request.setCookies(new Cookie("cortad_visit", "0f0e0d0c-aaaa"));
        request.addHeader("Cookie", "cortad_visit=0f0e0d0c-aaaa");
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, chain((req, res) -> {
            String in = new String(req.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            assertTrue(in.contains("Is my claim open?"));
            Requests.ask(client, model.url(), Requests.QUESTION);
            res.setContentType("text/plain");
            res.getOutputStream().write("Your claim is open.".getBytes(StandardCharsets.UTF_8));
        }));
        assertEquals("Your claim is open.", response.getContentAsString());

        Doc turn = sink.wait(1).get(0);
        assertEquals("header", turn.text("user_source"));
        assertEquals(Sink.digest("conversation", "conv-12345"), turn.text("conversation"));
        assertEquals("0f0e0d0c-aaaa", turn.text("visit"));
        assertEquals(200, turn.number("status"));
        assertEquals("Your claim is open.", turn.at("delivered").text("text"));
        assertEquals(1, turn.at("calls").items().size());
    }

    @Test
    void whatTheAppWritesThroughAWriterIsKeptToo() throws Exception {
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(json("{}"), response, chain((req, res) -> {
            Requests.ask(client, model.url(), Requests.QUESTION);
            res.setContentType("text/plain");
            res.getWriter().print("Your claim ");
            res.getWriter().println("is open. café");
            res.getWriter().flush();
        }));
        assertEquals("Your claim is open. café", response.getContentAsString().strip());
        assertEquals("Your claim is open. café", sink.wait(1).get(0).at("delivered").text("text").strip());
    }

    @Test
    void anExceptionOfTheAppsOwnPassesThroughAsItWasAndTheTurnSaysSo() throws Exception {
        IllegalStateException bug = new IllegalStateException("the app's own bug");
        AtomicReference<Throwable> seen = new AtomicReference<>();
        FilterChain throwing = chain((req, res) -> {
            Requests.ask(client, model.url(), Requests.QUESTION);
            throw bug;
        });
        try {
            filter.doFilter(json("{}"), new MockHttpServletResponse(), throwing);
        } catch (IllegalStateException thrown) {
            seen.set(thrown);
        }
        assertSame(bug, seen.get());
        Doc error = sink.wait(1).get(0).at("error");
        assertEquals("IllegalStateException", error.text("name"));
        assertFalse(error.text("message").contains("the app's own bug"));
    }

    @Test
    void aRequestThatGoesAsynchronousIsSettledWhenItCompletes() throws Exception {
        MockHttpServletRequest request = json("{\"chatId\":\"chat-async-1\"}");
        request.setUserPrincipal(() -> "member-9");
        request.setAsyncSupported(true);
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, chain((req, res) -> {
            req.getInputStream().readAllBytes();
            req.startAsync();
            Requests.ask(client, model.url(), Requests.QUESTION);
        }));
        Thread.sleep(150);
        assertEquals(0, sink.turns().size());
        res(request).complete();
        Doc turn = sink.wait(1).get(0);
        assertEquals(Sink.digest("user", "member-9"), turn.text("user"));
        assertEquals("request", turn.text("user_source"));
        assertEquals(1, turn.at("calls").items().size());
    }

    @Test
    void aRequestTheServerRecycledStillEndsItsTurnAsAbandonedAndTheNextIsWatched() throws Exception {
        for (int i = 0; i < 2; i++) {
            AtomicReference<Boolean> recycled = new AtomicReference<>(false);
            // Tomcat recycles the request and the response together once a person who left mid-stream is gone.
            MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/ask") {
                @Override
                public java.util.Enumeration<String> getHeaders(String name) {
                    if (recycled.get()) throw new IllegalStateException("The request object has been recycled");
                    return super.getHeaders(name);
                }

                @Override
                public String getRequestURI() {
                    if (recycled.get()) throw new IllegalStateException("The request object has been recycled");
                    return super.getRequestURI();
                }
            };
            request.setContentType("application/json");
            request.setContent("{\"chatId\":\"chat-gone-1\"}".getBytes(StandardCharsets.UTF_8));
            request.setUserPrincipal(() -> "member-9");
            request.setAsyncSupported(true);
            MockHttpServletResponse response = new MockHttpServletResponse() {
                @Override
                public int getStatus() {
                    if (recycled.get()) throw new IllegalStateException("The response object has been recycled");
                    return super.getStatus();
                }
            };
            filter.doFilter(request, response, chain((req, res) -> {
                req.getInputStream().readAllBytes();
                req.startAsync();
                Requests.ask(client, model.url(), Requests.QUESTION);
            }));
            recycled.set(true);
            res(request).complete();
        }
        List<Doc> turns = sink.wait(2);
        assertEquals(2, turns.size());
        for (Doc turn : turns) {
            assertEquals(Sink.digest("user", "member-9"), turn.text("user"));
            assertEquals("true", turn.text("aborted"));
        }
    }

    @Test
    void aResponseThatThrowsSomethingElseLetsTheRequestReturn() throws Exception {
        MockHttpServletResponse broken = new MockHttpServletResponse() {
            @Override
            public String getContentType() {
                throw new UnsupportedOperationException("a wrapper of another filter");
            }
        };
        filter.doFilter(json("{}"), broken, chain((req, res) -> Requests.ask(client, model.url(), Requests.QUESTION)));
    }

    @Test
    void theUserTheAppsAuthenticationSignedInIsThePersonAndNothingAClientSendsIs() throws Exception {
        MockHttpServletRequest signedIn = json("{\"userId\":\"body-user\"}");
        signedIn.setUserPrincipal(() -> "member-42");
        signedIn.addHeader("X-User-Id", "header-user");
        MockHttpServletRequest anonymous = json("{\"userId\":\"body-user\",\"user\":\"ana\"}");
        anonymous.addHeader("Authorization", "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0b2tlbi11c2VyIn0.c2ln");
        anonymous.addHeader("Cookie", "connect.sid=s%3Aopaque-session-value");
        for (MockHttpServletRequest request : List.of(signedIn, anonymous)) {
            filter.doFilter(request, new MockHttpServletResponse(), chain((req, res) -> {
                req.getInputStream().readAllBytes();
                Requests.ask(client, model.url(), Requests.QUESTION);
            }));
        }
        List<Doc> turns = sink.wait(2);
        assertEquals(Sink.digest("user", "member-42"), turns.get(0).text("user"));
        assertEquals("request", turns.get(0).text("user_source"));
        assertFalse(turns.get(1).at("user").present(), turns.get(1).toString());
    }

    @Test
    void theUserHeaderSentTwiceNamesNoOne() throws Exception {
        MockHttpServletRequest request = json("{\"conversationId\":\"conv-12345\"}");
        request.addHeader("X-User-Id", "client-user");
        request.addHeader("X-User-Id", "gateway-user");
        filter.doFilter(request, new MockHttpServletResponse(), chain((req, res) -> {
            req.getInputStream().readAllBytes();
            Requests.ask(client, model.url(), Requests.QUESTION);
        }));
        Doc turn = sink.wait(1).get(0);
        assertFalse(turn.at("user").present(), turn.toString());
        assertEquals(Sink.digest("conversation", "conv-12345"), turn.text("conversation"));
    }

    private static MockAsyncContext res(MockHttpServletRequest request) {
        return (MockAsyncContext) request.getAsyncContext();
    }

    @Test
    void aBodyThatIsNotJsonIsNotWrappedAndANestedFilterPassesThrough() throws Exception {
        MockHttpServletRequest form = new MockHttpServletRequest("POST", "/form");
        form.setContentType("application/x-www-form-urlencoded");
        AtomicReference<ServletRequest> seen = new AtomicReference<>();
        filter.doFilter(form, new MockHttpServletResponse(), chain((req, res) -> seen.set(req)));
        assertSame(seen.get().getClass(), seen.get() instanceof MockHttpServletRequest ? MockHttpServletRequest.class : null);

        AtomicReference<ServletRequest> inner = new AtomicReference<>();
        MockHttpServletRequest outer = json("{}");
        filter.doFilter(outer, new MockHttpServletResponse(), chain((req, res) ->
                filter.doFilter(req, res, chain((r, s) -> inner.set(r)))));
        assertSame(outer, ((jakarta.servlet.ServletRequestWrapper) inner.get()).getRequest());
    }

    @Test
    void aPersonWhoWentAwayMarksTheTurnAbortedAndTheWriteFailsAsItWould() throws Exception {
        MockHttpServletResponse gone = new MockHttpServletResponse() {
            @Override
            public jakarta.servlet.ServletOutputStream getOutputStream() {
                return new jakarta.servlet.ServletOutputStream() {
                    @Override
                    public void write(int b) throws IOException {
                        throw new IOException("Broken pipe");
                    }

                    @Override
                    public boolean isReady() {
                        return true;
                    }

                    @Override
                    public void setWriteListener(jakarta.servlet.WriteListener listener) {}
                };
            }
        };
        assertThrows(IOException.class, () -> filter.doFilter(json("{}"), gone, chain((req, res) -> {
            Requests.ask(client, model.url(), Requests.QUESTION);
            res.getOutputStream().write(new byte[] {1});
        })));
        assertEquals("true", sink.wait(1).get(0).text("aborted"));
    }

    @Test
    void manyRequestsAtOnceAreEachTheirOwnTurn() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(16);
        for (int i = 0; i < 50; i++) {
            int n = i;
            pool.submit(() -> {
                MockHttpServletRequest request = json("{}");
                request.addHeader("X-User-Id", "u" + n);
                filter.doFilter(request, new MockHttpServletResponse(), chain((req, res) ->
                        Requests.ask(client, model.url(), Requests.QUESTION.replace("Is my claim open?", "n" + n))));
                return null;
            });
        }
        pool.shutdown();
        assertTrue(pool.awaitTermination(30, java.util.concurrent.TimeUnit.SECONDS));
        java.util.Set<String> people = new java.util.HashSet<>();
        for (Doc turn : sink.wait(50)) {
            assertEquals(1, turn.at("calls").items().size());
            assertTrue(people.add(turn.text("user")), turn.text("user") + " twice in " + people.size() + " " + turn);
        }
    }

    /** A response whose writer, like a container's, swallows the failure of a person who went away. */
    private static final class GoneWriter extends MockHttpServletResponse {
        private final boolean committed;

        GoneWriter(boolean committed) {
            this.committed = committed;
        }

        @Override
        public java.io.PrintWriter getWriter() {
            return new java.io.PrintWriter(new java.io.Writer() {
                @Override
                public void write(char[] chars, int off, int len) throws IOException {
                    throw new IOException("Broken pipe");
                }

                @Override
                public void flush() throws IOException {
                    throw new IOException("Broken pipe");
                }

                @Override
                public void close() {}
            });
        }

        @Override
        public boolean isCommitted() {
            return committed;
        }
    }

    @Test
    void aPersonWhoWentAwayIsSeenThroughAWriterToo() throws Exception {
        filter.doFilter(json("{}"), new GoneWriter(true), chain((req, res) -> {
            Requests.ask(client, model.url(), Requests.QUESTION);
            res.setContentType("text/plain");
            res.getWriter().print("Your claim is open.");
        }));
        assertEquals("true", sink.wait(1).get(0).text("aborted"));
    }

    @Test
    void aPersonWhoWentAwayIsSeenWhenTheAppFlushesAStream() throws Exception {
        filter.doFilter(json("{}"), new GoneWriter(false), chain((req, res) -> {
            Requests.ask(client, model.url(), Requests.QUESTION);
            res.getWriter().print("Your claim ");
            res.getWriter().flush();
        }));
        assertEquals("true", sink.wait(1).get(0).text("aborted"));
    }

    @Test
    void aPersonWhoStayedIsNotMarkedAborted() throws Exception {
        filter.doFilter(json("{}"), new MockHttpServletResponse(), chain((req, res) -> {
            Requests.ask(client, model.url(), Requests.QUESTION);
            res.setContentType("text/plain");
            res.getWriter().print("Your claim is open.");
            res.getWriter().flush();
        }));
        assertFalse(sink.wait(1).get(0).at("aborted").present());
    }

    @Test
    void textWrittenBeforeTheAppSetsItsTypeIsStillSentWithTheTypeItEndedWith() throws Exception {
        filter.doFilter(json("{}"), new MockHttpServletResponse(), chain((req, res) -> {
            Requests.ask(client, model.url(), Requests.QUESTION);
            res.getWriter().print("Your claim is open.");
            res.setContentType("text/plain");
        }));
        Doc delivered = sink.wait(1).get(0).at("delivered");
        assertTrue(delivered.text("type").startsWith("text/plain"), delivered.toString());
        assertEquals("Your claim is open.", delivered.text("text"));
    }
}
