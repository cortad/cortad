package com.cortad.sdktest.mvc;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
class SpringAiChat {
    private final ChatClient chat;

    SpringAiChat(ChatClient.Builder chat) {
        this.chat = chat.build();
    }

    @PostMapping(path = "/spring-ai", produces = "text/plain")
    String ask(@RequestBody String request) {
        chat.prompt().user("Is my claim open?").call().content();
        chat.prompt().user("Is my claim open?").stream().content().collectList().block();
        return "Your claim is open.";
    }
}
