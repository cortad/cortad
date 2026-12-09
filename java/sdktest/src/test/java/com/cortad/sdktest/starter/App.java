package com.cortad.sdktest.starter;

import org.springframework.boot.autoconfigure.SpringBootApplication;

/**
 * A Spring Boot app whose LangChain4j models come from LangChain4j's own starter. Spring AI's
 * OpenAI configurations name a bean as LangChain4j's does, so they are left out of this one.
 */
@SpringBootApplication(excludeName = {
    "org.springframework.ai.model.openai.autoconfigure.OpenAiChatAutoConfiguration",
    "org.springframework.ai.model.openai.autoconfigure.OpenAiDecisionAutoConfiguration",
    "org.springframework.ai.model.openai.autoconfigure.OpenAiImageAutoConfiguration",
    "org.springframework.ai.model.openai.autoconfigure.OpenAiEmbeddingAutoConfiguration",
    "org.springframework.ai.model.openai.autoconfigure.OpenAiAudioSpeechAutoConfiguration",
    "org.springframework.ai.model.openai.autoconfigure.OpenAiAudioTranscriptionAutoConfiguration",
    "org.springframework.ai.model.openai.autoconfigure.OpenAiModerationAutoConfiguration",
    "org.springframework.ai.model.openai.autoconfigure.OpenAiResponsesChatAutoConfiguration"})
public class App {}
