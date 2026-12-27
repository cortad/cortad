package com.cortad.sdktest;

import com.cortad.Served;
import org.junit.jupiter.api.Test;

/** LangChain4j's Spring Boot starter: its models call through Boot's RestClient, and stream on a thread of its own. */
class LangChain4jSpringSdkTest {
    @Test
    void wholeAndStreamedCallsAreOneTurnWithNoLineOfCortad() throws Exception {
        Served.read(Served.ask(Apps.STARTER, "/langchain4j-spring"), "gpt-test");
    }
}
