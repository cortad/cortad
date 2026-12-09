package com.cortad.sdktest.mvc;

import com.cortad.Cortad;
import dev.langchain4j.http.client.jdk.JdkHttpClientBuilder;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.chat.StreamingChatModel;
import dev.langchain4j.model.chat.response.ChatResponse;
import dev.langchain4j.model.chat.response.StreamingChatResponseHandler;
import dev.langchain4j.model.openai.OpenAiChatModel;
import dev.langchain4j.model.openai.OpenAiStreamingChatModel;
import java.net.http.HttpClient;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
class LangChain4jChat {
    private final ChatModel jdkChat;
    private final StreamingChatModel jdkStreaming;

    LangChain4jChat(@Value("${origin}") String origin) {
        JdkHttpClientBuilder http = new JdkHttpClientBuilder()
                .httpClientBuilder(Cortad.watch(HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)));
        this.jdkChat = OpenAiChatModel.builder().httpClientBuilder(http).baseUrl(origin + "/openai/v1")
                .apiKey("sk-test").modelName("gpt-test").build();
        this.jdkStreaming = OpenAiStreamingChatModel.builder().httpClientBuilder(http).baseUrl(origin + "/openai/v1")
                .apiKey("sk-test").modelName("gpt-test").build();
    }

    @PostMapping(path = "/langchain4j-jdk", produces = "text/plain")
    String jdk(@RequestBody String request) throws Exception {
        jdkChat.chat("Is my claim open?");
        stream(jdkStreaming);
        return "Your claim is open.";
    }

    static void stream(StreamingChatModel model) throws Exception {
        CompletableFuture<ChatResponse> done = new CompletableFuture<>();
        model.chat("Is my claim open?", new StreamingChatResponseHandler() {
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
    }
}
