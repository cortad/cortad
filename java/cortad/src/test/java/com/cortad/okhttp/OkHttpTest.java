package com.cortad.okhttp;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Incoming;
import com.cortad.Model;
import com.cortad.Requests;
import com.cortad.Sink;
import com.cortad.Sink.Doc;
import java.io.IOException;
import com.cortad.Cortad;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.Dispatcher;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class OkHttpTest {
    private static final MediaType JSON = MediaType.get("application/json");

    private Sink sink;
    private Model model;
    private final OkHttpClient client = new OkHttpClient.Builder().addInterceptor(new CortadInterceptor()).build();

    @BeforeEach
    void start() throws Exception {
        sink = Sink.on();
        model = new Model();
    }

    @AfterEach
    void stop() {
        client.dispatcher().executorService().shutdown();
        client.connectionPool().evictAll();
        model.close();
        sink.close();
    }

    private Request chat(String body) {
        return new Request.Builder().url(model.url() + "/v1/chat/completions").post(RequestBody.create(body, JSON)).build();
    }

    @Test
    void wholeAndStreamedCallsOfOneRequestAreOneTurnAndTheBytesAreTheAppsOwn() throws Exception {
        Requests.serving(new Incoming("user-1", null, null, null, null, "/chat"), 200, turn -> {
            try (Response whole = client.newCall(chat(Requests.QUESTION)).execute()) {
                assertEquals(Model.ANSWER, whole.body().string());
            }
            try (Response streamed = client.newCall(chat(Requests.STREAMED)).execute()) {
                assertTrue(streamed.body().string().endsWith("data: [DONE]\n\n"));
            }
            try (Response search = client.newCall(new Request.Builder().url(model.url() + "/search").build()).execute()) {
                assertEquals("{\"hits\":1}", search.body().string());
            }
        });
        assertEquals(List.of(Requests.QUESTION, Requests.STREAMED, ""), model.received);
        Doc turn = sink.wait(1).get(0);
        assertEquals(2, turn.at("calls").items().size());
        assertEquals(1, turn.at("steps").items().size());
        assertTrue(turn.at("calls").at(0).text("sent").contains("\"role\":\"system\""));
        assertTrue(turn.at("calls").at(0).text("got").contains("Your claim is open."));
        assertTrue(turn.at("calls").at(1).text("type").contains("event-stream"));
        assertTrue(turn.at("calls").at(1).text("got").contains("[DONE]"));
        assertFalse(turn.at("calls").at(1).at("error").present());
    }

    @Test
    void aBodyClosedBeforeItsEndIsCut() throws Exception {
        try (Response response = client.newCall(new Request.Builder().url(model.url() + "/v1/chat/completions?cut=1")
                .post(RequestBody.create(Requests.STREAMED, JSON)).build()).execute()) {
            response.body().source().readUtf8Line();
        }
        Doc cut = sink.wait(1).get(0).at("calls").at(0);
        assertEquals("AbortError", cut.at("error").text("name"));
    }

    @Test
    void anAsynchronousCallJoinsTheRequestOnlyThroughCarry() throws Exception {
        ExecutorService pool = Executors.newCachedThreadPool();
        OkHttpClient carried = new OkHttpClient.Builder().addInterceptor(new CortadInterceptor())
                .dispatcher(new Dispatcher(Cortad.carry(pool))).build();
        OkHttpClient plain = new OkHttpClient.Builder().addInterceptor(new CortadInterceptor())
                .dispatcher(new Dispatcher(pool)).build();
        Requests.serving(new Incoming("user-1", null, null, null, null, "/chat"), 200, turn -> {
            for (OkHttpClient each : List.of(carried, plain)) {
                CompletableFuture<String> done = new CompletableFuture<>();
                each.newCall(chat(Requests.QUESTION)).enqueue(new Callback() {
                    @Override
                    public void onFailure(Call call, IOException e) {
                        done.completeExceptionally(e);
                    }

                    @Override
                    public void onResponse(Call call, Response response) throws IOException {
                        try (response) {
                            done.complete(response.body().string());
                        }
                    }
                });
                assertEquals(Model.ANSWER, done.get(10, TimeUnit.SECONDS));
            }
        });
        List<Doc> turns = sink.wait(2);
        assertEquals(1, turns.stream().filter(t -> t.at("status").present()).count());
        pool.shutdown();
    }

    @Test
    void aFailedCallIsTheSameExceptionAndTheCallSaysSo() throws Exception {
        Request dead = new Request.Builder().url("http://127.0.0.1:1/v1/chat/completions").post(RequestBody.create("{}", JSON)).build();
        try {
            client.newCall(dead).execute();
            throw new AssertionError("a closed port answered");
        } catch (IOException expected) {
            assertEquals("ConnectException", sink.wait(1).get(0).at("calls").at(0).at("error").text("name"));
        }
    }
}
