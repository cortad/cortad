package com.cortad.sdktest.mvc;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.restclient.RestTemplateBuilder;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestTemplate;

/** A RestTemplate from Boot's builder, whole and read as it streams. */
@RestController
@SuppressWarnings("removal")
class RestTemplateChat {
    private static final Map<String, Object> WHOLE = Map.of("model", "gpt-test",
            "messages", List.of(Map.of("role", "user", "content", "Is my claim open?")));

    private final RestTemplate template;
    private final String origin;

    RestTemplateChat(RestTemplateBuilder template, @Value("${origin}") String origin) {
        this.template = template.build();
        this.origin = origin;
    }

    @PostMapping(path = "/rest-template", produces = "text/plain")
    String ask(@RequestBody String request) {
        template.postForObject(origin + "/openai/v1/chat/completions", WHOLE, String.class);
        template.execute(origin + "/openai/v1/chat/completions", HttpMethod.POST, out -> {
            out.getHeaders().setContentType(MediaType.APPLICATION_JSON);
            out.getBody().write("{\"model\":\"gpt-test\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"Is my claim open?\"}]}".getBytes(StandardCharsets.UTF_8));
        }, in -> new BufferedReader(new InputStreamReader(in.getBody(), StandardCharsets.UTF_8)).lines().toList());
        return "Your claim is open.";
    }
}
