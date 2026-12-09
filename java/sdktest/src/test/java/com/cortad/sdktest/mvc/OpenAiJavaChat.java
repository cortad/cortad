package com.cortad.sdktest.mvc;

import com.cortad.okhttp.CortadInterceptor;
import com.openai.client.OpenAIClient;
import com.openai.client.OpenAIClientAsync;
import com.openai.client.okhttp.OpenAIOkHttpClient;
import com.openai.client.okhttp.OpenAIOkHttpClientAsync;
import com.openai.models.chat.completions.ChatCompletionCreateParams;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
class OpenAiJavaChat {
    private final OpenAIClient sync;
    private final OpenAIClientAsync async;
    private final ChatCompletionCreateParams params = ChatCompletionCreateParams.builder()
            .model("gpt-test").addUserMessage("Is my claim open?").build();

    OpenAiJavaChat(@Value("${origin}") String origin) {
        this.sync = OpenAIOkHttpClient.builder().baseUrl(origin + "/openai/v1").apiKey("sk-test").maxRetries(0)
                .addInterceptor(new CortadInterceptor()).build();
        this.async = OpenAIOkHttpClientAsync.builder().baseUrl(origin + "/openai/v1").apiKey("sk-test").maxRetries(0)
                .addInterceptor(new CortadInterceptor()).build();
    }

    @PostMapping(path = "/openai-java", produces = "text/plain")
    String sync(@RequestBody String request) {
        sync.chat().completions().create(params);
        try (var stream = sync.chat().completions().createStreaming(params)) {
            stream.stream().forEach(chunk -> {});
        }
        return "Your claim is open.";
    }

    @PostMapping(path = "/openai-java-async", produces = "text/plain")
    String async(@RequestBody String request) throws Exception {
        async.chat().completions().create(params).get(15, TimeUnit.SECONDS);
        async.chat().completions().createStreaming(params).subscribe(chunk -> {}).onCompleteFuture().get(15, TimeUnit.SECONDS);
        return "Your claim is open.";
    }
}
