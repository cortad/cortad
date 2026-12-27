package com.cortad.sdktest;

import com.cortad.Node;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;

/** The apps the tests call, each started once and left to the end of the run. */
final class Apps {
    private static final String V1 = Node.ORIGIN + "/openai/v1";

    static final int MVC = start(com.cortad.sdktest.mvc.App.class,
            "origin=" + Node.ORIGIN,
            "spring.ai.openai.api-key=sk-test",
            "spring.ai.openai.base-url=" + (System.getProperty("generation", "boot4").equals("boot3") ? Node.ORIGIN + "/openai" : V1),
            "spring.ai.openai.chat.options.model=gpt-test");

    static final int STARTER = start(com.cortad.sdktest.starter.App.class,
            "langchain4j.open-ai.chat-model.api-key=sk-test",
            "langchain4j.open-ai.chat-model.base-url=" + V1,
            "langchain4j.open-ai.chat-model.model-name=gpt-test",
            "langchain4j.open-ai.streaming-chat-model.api-key=sk-test",
            "langchain4j.open-ai.streaming-chat-model.base-url=" + V1,
            "langchain4j.open-ai.streaming-chat-model.model-name=gpt-test");

    static final int REACTIVE = start(com.cortad.sdktest.reactive.App.class,
            "spring.main.web-application-type=reactive", "origin=" + Node.ORIGIN, "spring.ai.openai.api-key=sk-test");

    private Apps() {}

    private static int start(Class<?> app, String... properties) {
        ConfigurableApplicationContext context = new SpringApplicationBuilder(app)
                .properties("server.port=0").properties(properties).run();
        Runtime.getRuntime().addShutdownHook(new Thread(context::close));
        return Integer.parseInt(context.getEnvironment().getProperty("local.server.port"));
    }
}
