package com.cortad.spring;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.cortad.Cortad;
import com.cortad.Model;
import com.cortad.Requests;
import com.cortad.Sink;
import com.cortad.Sink.Doc;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.buffer.DefaultDataBufferFactory;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.client.reactive.JdkClientHttpConnector;
import org.springframework.http.server.reactive.ServerHttpResponseDecorator;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

class WebFilterTest {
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

    @Test
    void aReactiveRequestIsOneTurnThroughTheReactorContextWithNoThreadToHoldIt() throws Exception {
        WebClient client = WebClient.builder().baseUrl(model.url())
                .clientConnector(new JdkClientHttpConnector(java.net.http.HttpClient.newBuilder().version(java.net.http.HttpClient.Version.HTTP_1_1).build()))
                .filter(new ClientFilter()).build();
        MockServerWebExchange exchange = MockServerWebExchange.from(MockServerHttpRequest.post("/api/ask")
                .header("X-User-Id", "user-7").contentType(MediaType.APPLICATION_JSON)
                .body("{\"conversationId\":\"conv-12345\"}"));
        WebFilterChain chain = served -> served.getRequest().getBody().then()
                .then(CortadWebFilter.identify("member-42", Map.of("plan", "pro")))
                .then(CortadWebFilter.hide("Claim"))
                .then(client.post().uri("/v1/chat/completions").contentType(MediaType.APPLICATION_JSON)
                        .bodyValue(Requests.QUESTION).retrieve().bodyToMono(String.class))
                .flatMap(body -> {
                    served.getResponse().getHeaders().setContentType(MediaType.TEXT_PLAIN);
                    return served.getResponse().writeWith(Mono.just(new DefaultDataBufferFactory()
                            .wrap("Your claim is open.".getBytes(StandardCharsets.UTF_8))));
                });
        new CortadWebFilter().filter(exchange, chain).block();

        Doc turn = sink.wait(1).get(0);
        assertEquals("app", turn.text("user_source"));
        assertEquals("pro", turn.at("properties").text("plan"));
        assertEquals(Sink.digest("conversation", "conv-12345"), turn.text("conversation"));
        assertEquals(1, turn.at("calls").items().size());
        assertTrue(turn.at("calls").at(0).text("got").contains("Your [redacted:hidden] is open."));
        assertEquals("Your [redacted:hidden] is open.", turn.at("delivered").text("text"));
        assertEquals(200, turn.number("status"));
        assertTrue(Cortad.flush(java.time.Duration.ofSeconds(1)));
    }

    @Test
    void aResponseTheServerRecycledStillEndsItsTurnAndTheNextRequestIsWatched() throws Exception {
        WebClient client = WebClient.builder().baseUrl(model.url())
                .clientConnector(new JdkClientHttpConnector(java.net.http.HttpClient.newBuilder().version(java.net.http.HttpClient.Version.HTTP_1_1).build()))
                .filter(new ClientFilter()).build();
        for (int i = 0; i < 2; i++) {
            MockServerWebExchange mock = MockServerWebExchange.from(MockServerHttpRequest.get("/chat"));
            // Tomcat recycles the response once a person who left mid-stream is gone.
            ServerWebExchange exchange = mock.mutate().response(new ServerHttpResponseDecorator(mock.getResponse()) {
                @Override
                public HttpStatusCode getStatusCode() {
                    throw new IllegalStateException("The response object has been recycled and is no longer associated with this facade");
                }
            }).build();
            WebFilterChain chain = served -> client.post().uri("/v1/chat/completions").contentType(MediaType.APPLICATION_JSON)
                    .bodyValue(Requests.QUESTION).retrieve().bodyToMono(String.class).then();
            new CortadWebFilter().filter(exchange, chain).block();
        }
        assertEquals(2, sink.wait(2).size());
    }

    @Test
    void theUserHeaderSentTwiceNamesNoOne() throws Exception {
        WebClient client = WebClient.builder().baseUrl(model.url())
                .clientConnector(new JdkClientHttpConnector(java.net.http.HttpClient.newBuilder().version(java.net.http.HttpClient.Version.HTTP_1_1).build()))
                .filter(new ClientFilter()).build();
        MockServerWebExchange exchange = MockServerWebExchange.from(MockServerHttpRequest.get("/chat")
                .header("X-User-Id", "client-user", "gateway-user"));
        WebFilterChain chain = served -> client.post().uri("/v1/chat/completions").contentType(MediaType.APPLICATION_JSON)
                .bodyValue(Requests.QUESTION).retrieve().bodyToMono(String.class).then();
        new CortadWebFilter().filter(exchange, chain).block();

        Doc turn = sink.wait(1).get(0);
        assertFalse(turn.at("user").present(), turn.toString());
        assertEquals(1, turn.at("calls").items().size());
    }
}
