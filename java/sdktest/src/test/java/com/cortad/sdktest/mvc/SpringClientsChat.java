package com.cortad.sdktest.mvc;

import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;
import org.springframework.web.reactive.function.client.WebClient;

/** Calls shaped as Spring AI 1 makes them: a RestClient from Boot's builder, a WebClient for the stream. */
@RestController
class SpringClientsChat {
    private static final Map<String, Object> WHOLE = Map.of("model", "gpt-test",
            "messages", List.of(Map.of("role", "user", "content", "Is my claim open?")));
    private static final Map<String, Object> STREAMED = Map.of("model", "gpt-test", "stream", true,
            "messages", List.of(Map.of("role", "user", "content", "Is my claim open?")));

    private final RestClient rest;
    private final WebClient web;

    SpringClientsChat(RestClient.Builder rest, WebClient.Builder web, @Value("${origin}") String origin) {
        this.rest = rest.baseUrl(origin + "/openai").build();
        this.web = web.baseUrl(origin + "/openai").build();
    }

    @PostMapping(path = "/rest-client", produces = "text/plain")
    String restClient(@RequestBody String request) {
        rest.post().uri("/v1/chat/completions").body(WHOLE).retrieve().body(String.class);
        web.post().uri("/v1/chat/completions").bodyValue(STREAMED).retrieve().bodyToFlux(String.class).collectList().block();
        return "Your claim is open.";
    }

}
