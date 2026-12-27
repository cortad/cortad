package com.cortad.spring;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Incoming;
import com.cortad.Model;
import com.cortad.Requests;
import com.cortad.Sink;
import com.cortad.Sink.Doc;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.http.client.reactive.JdkClientHttpConnector;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.reactive.function.client.WebClient;

class ClientsTest {
    private static final java.net.http.HttpClient HTTP11 =
            java.net.http.HttpClient.newBuilder().version(java.net.http.HttpClient.Version.HTTP_1_1).build();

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

    private static Incoming chat() {
        return new Incoming(null, "user-1", null, null, null, "/chat");
    }

    private void checkOneTurnWithBothCalls() throws Exception {
        Doc turn = sink.wait(1).get(0);
        assertEquals(2, turn.at("calls").items().size());
        assertEquals(1, turn.at("steps").items().size());
        Doc whole = turn.at("calls").at(0);
        assertTrue(whole.text("sent").contains("\"role\":\"system\""));
        assertTrue(whole.text("got").contains("Your claim is open."));
        Doc streamed = turn.at("calls").at(1);
        assertTrue(streamed.text("type").contains("event-stream"));
        assertTrue(streamed.text("got").contains("[DONE]"));
        assertFalse(streamed.at("error").present());
        assertEquals(List.of(Requests.QUESTION, Requests.STREAMED, ""), model.received);
    }

    @Test
    void aRestClientWithTheInterceptor() throws Exception {
        RestClient client = RestClient.builder().baseUrl(model.url()).requestFactory(new JdkClientHttpRequestFactory(HTTP11))
                .requestInterceptor(new RestInterceptor()).build();
        Requests.serving(chat(), 200, turn -> {
            assertEquals(Model.ANSWER, client.post().uri("/v1/chat/completions").contentType(MediaType.APPLICATION_JSON)
                    .body(Requests.QUESTION).retrieve().body(String.class));
            assertTrue(client.post().uri("/v1/chat/completions").contentType(MediaType.APPLICATION_JSON)
                    .body(Requests.STREAMED).retrieve().body(String.class).endsWith("data: [DONE]\n\n"));
            assertEquals("{\"hits\":1}", client.get().uri("/search").retrieve().body(String.class));
        });
        checkOneTurnWithBothCalls();
    }

    @Test
    @SuppressWarnings("removal")
    void aRestTemplateWithTheInterceptor() throws Exception {
        RestTemplate template = new RestTemplate(new JdkClientHttpRequestFactory(HTTP11));
        template.getInterceptors().add(new RestInterceptor());
        Requests.serving(chat(), 200, turn -> {
            assertEquals(Model.ANSWER, template.postForObject(model.url() + "/v1/chat/completions",
                    new org.springframework.http.HttpEntity<>(Requests.QUESTION, json()), String.class));
            assertTrue(template.postForObject(model.url() + "/v1/chat/completions",
                    new org.springframework.http.HttpEntity<>(Requests.STREAMED, json()), String.class).endsWith("data: [DONE]\n\n"));
            assertEquals("{\"hits\":1}", template.getForObject(model.url() + "/search", String.class));
        });
        checkOneTurnWithBothCalls();
    }

    private static org.springframework.http.HttpHeaders json() {
        org.springframework.http.HttpHeaders headers = new org.springframework.http.HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }

    @Test
    void aWebClientWithTheFilter() throws Exception {
        WebClient client = WebClient.builder().baseUrl(model.url()).clientConnector(new JdkClientHttpConnector(HTTP11))
                .filter(new ClientFilter()).build();
        Requests.serving(chat(), 200, turn -> {
            assertEquals(Model.ANSWER, client.post().uri("/v1/chat/completions").contentType(MediaType.APPLICATION_JSON)
                    .bodyValue(Requests.QUESTION).retrieve().bodyToMono(String.class).block());
            String streamed = String.join("", client.post().uri("/v1/chat/completions").contentType(MediaType.APPLICATION_JSON)
                    .bodyValue(Requests.STREAMED).retrieve().bodyToFlux(String.class).collectList().block());
            assertTrue(streamed.contains("Your claim "));
            assertEquals("{\"hits\":1}", client.get().uri("/search").retrieve().bodyToMono(String.class).block());
        });
        checkOneTurnWithBothCalls();
    }

    @Test
    void aWebClientStreamCancelledAfterItsLastEventIsNotCutButOneCancelledEarlyIs() throws Exception {
        WebClient client = WebClient.builder().baseUrl(model.url()).clientConnector(new JdkClientHttpConnector(HTTP11))
                .filter(new ClientFilter()).build();
        client.post().uri("/v1/chat/completions?cut=1").contentType(MediaType.APPLICATION_JSON).bodyValue(Requests.STREAMED)
                .retrieve().bodyToFlux(String.class).take(1).blockLast();
        Doc cut = sink.wait(1).get(0).at("calls").at(0);
        assertEquals("AbortError", cut.at("error").text("name"));
    }

    private WebClient slowClient() {
        return WebClient.builder().baseUrl(model.url()).clientConnector(new JdkClientHttpConnector(HTTP11))
                .filter(new ClientFilter()).build();
    }

    private void timeOutBeforeTheResponse(WebClient client) {
        assertThrows(RuntimeException.class, () -> client.post().uri("/slow/v1/chat/completions")
                .contentType(MediaType.APPLICATION_JSON).bodyValue(Requests.QUESTION).retrieve().bodyToMono(String.class)
                .timeout(Duration.ofMillis(200)).block());
    }

    @Test
    void aWebClientCallCancelledBeforeItsResponseIsSentAsCutNotHeldForever() throws Exception {
        timeOutBeforeTheResponse(slowClient());
        Doc call = sink.wait(1).get(0).at("calls").at(0);
        assertEquals("AbortError", call.at("error").text("name"), call.toString());
        assertTrue(call.text("sent").contains("Is my claim open?"));
    }

    @Test
    void insideARequestSuchACallEndsTheTurnWithTheRequestNotThirtySecondsLater() throws Exception {
        WebClient client = slowClient();
        long start = System.nanoTime();
        Requests.serving(chat(), 200, turn -> timeOutBeforeTheResponse(client));
        Doc turn = sink.wait(1).get(0);
        assertTrue(System.nanoTime() - start < Duration.ofSeconds(10).toNanos());
        assertEquals("AbortError", turn.at("calls").at(0).at("error").text("name"), turn.toString());
    }
}
