package com.cortad.sdktest;

import com.cortad.Served;
import org.junit.jupiter.api.Test;

/** Spring AI 1 on Spring Boot 3. */
class SpringAiSdkTest {
    /** Spring AI 1 calls through Boot's RestClient and WebClient builders, so both calls join. */
    @Test
    void wholeAndStreamedCallsAreOneTurnWithNoLineOfCortad() throws Exception {
        Served.read(Served.ask(Apps.MVC, "/spring-ai"), "gpt-test");
    }
}
