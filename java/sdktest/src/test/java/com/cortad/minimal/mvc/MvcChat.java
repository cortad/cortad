package com.cortad.minimal.mvc;

import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;

/** What a plain Spring Boot web app does: a RestClient from Boot's builder, whole and streamed. */
@RestController
class MvcChat {
    private static final Map<String, Object> WHOLE = Map.of("model", "gpt-test",
            "messages", List.of(Map.of("role", "user", "content", "Is my claim open?")));
    private static final Map<String, Object> STREAMED = Map.of("model", "gpt-test", "stream", true,
            "messages", List.of(Map.of("role", "user", "content", "Is my claim open?")));

    private final RestClient rest;

    MvcChat(RestClient.Builder rest, @Value("${origin}") String origin) {
        this.rest = rest.baseUrl(origin + "/openai").build();
    }

    @PostMapping(path = "/chat", produces = "text/plain")
    String ask(@RequestBody String request) {
        rest.post().uri("/v1/chat/completions").body(WHOLE).retrieve().body(String.class);
        rest.post().uri("/v1/chat/completions").body(STREAMED).retrieve().body(String.class);
        return "Your claim is open.";
    }
}
