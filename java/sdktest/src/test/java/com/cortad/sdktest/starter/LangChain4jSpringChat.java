package com.cortad.sdktest.starter;

import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.chat.StreamingChatModel;
import dev.langchain4j.model.chat.response.ChatResponse;
import dev.langchain4j.model.chat.response.StreamingChatResponseHandler;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
class LangChain4jSpringChat {
    private final ChatModel chat;
    private final StreamingChatModel streaming;

    LangChain4jSpringChat(ChatModel chat, StreamingChatModel streaming) {
        this.chat = chat;
        this.streaming = streaming;
    }

    @PostMapping(path = "/langchain4j-spring", produces = "text/plain")
    String ask(@RequestBody String request) throws Exception {
        chat.chat("Is my claim open?");
        CompletableFuture<ChatResponse> done = new CompletableFuture<>();
        streaming.chat("Is my claim open?", new StreamingChatResponseHandler() {
            @Override
            public void onPartialResponse(String partial) {}

            @Override
            public void onCompleteResponse(ChatResponse response) {
                done.complete(response);
            }

            @Override
            public void onError(Throwable error) {
                done.completeExceptionally(error);
            }
        });
        done.get(15, TimeUnit.SECONDS);
        return "Your claim is open.";
    }
}
