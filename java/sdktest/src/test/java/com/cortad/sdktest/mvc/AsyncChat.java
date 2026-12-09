package com.cortad.sdktest.mvc;

import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;

/** Work Spring MVC runs on its own executor after the request thread has returned. */
@RestController
class AsyncChat {
    private static final Map<String, Object> WHOLE = Map.of("model", "gpt-test",
            "messages", List.of(Map.of("role", "user", "content", "Is my claim open?")));

    private final RestClient rest;

    AsyncChat(RestClient.Builder rest, @Value("${origin}") String origin) {
        this.rest = rest.baseUrl(origin + "/openai").build();
    }

    @PostMapping(path = "/callable", produces = "text/plain")
    Callable<String> ask(@RequestBody String request) {
        return () -> {
            rest.post().uri("/v1/chat/completions").body(WHOLE).retrieve().body(String.class);
            return "Your claim is open.";
        };
    }
}
