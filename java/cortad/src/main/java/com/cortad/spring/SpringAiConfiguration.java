package com.cortad.spring;

import com.cortad.okhttp.CortadInterceptor;
import org.springframework.ai.openai.http.okhttp.OpenAiHttpClientBuilderCustomizer;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Spring AI 2 talks to OpenAI through the official SDK and OkHttp, not through Spring's HTTP clients.
 * It hands each client's builder to every customizer bean, and its dispatcher carries the request's
 * context to OkHttp's threads, so a streamed call joins the request that made it.
 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnClass(name = {
    "org.springframework.ai.openai.http.okhttp.OpenAiHttpClientBuilderCustomizer",
    "okhttp3.Interceptor"})
class SpringAiConfiguration {
    @Bean
    OpenAiHttpClientBuilderCustomizer cortadOpenAiHttpClient() {
        return builder -> builder.interceptor(new CortadInterceptor());
    }
}
