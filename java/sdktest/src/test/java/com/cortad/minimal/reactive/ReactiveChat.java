package com.cortad.minimal.reactive;

import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.core.publisher.Mono;

/** What a plain Spring Boot WebFlux app does: a WebClient from Boot's builder, whole and streamed. */
@RestController
class ReactiveChat {
    private static final Map<String, Object> WHOLE = Map.of("model", "gpt-test",
            "messages", List.of(Map.of("role", "user", "content", "Is my claim open?")));
    private static final Map<String, Object> STREAMED = Map.of("model", "gpt-test", "stream", true,
            "messages", List.of(Map.of("role", "user", "content", "Is my claim open?")));

    private final WebClient web;

    ReactiveChat(WebClient.Builder web, @Value("${origin}") String origin) {
        this.web = web.baseUrl(origin + "/openai").build();
    }

    @PostMapping(path = "/chat", produces = "text/plain")
    Mono<String> ask(@RequestBody String request) {
        return web.post().uri("/v1/chat/completions").bodyValue(WHOLE).retrieve().bodyToMono(String.class)
                .then(web.post().uri("/v1/chat/completions").bodyValue(STREAMED).retrieve().bodyToFlux(String.class).collectList())
                .thenReturn("Your claim is open.");
    }
}
