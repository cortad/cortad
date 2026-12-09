package com.cortad.sdktest;

import com.cortad.Served;
import org.junit.jupiter.api.Test;

/** Spring AI 2 on Spring Boot 4. */
class SpringAiSdkTest {
    /** Spring AI 2 calls whole through openai-java's blocking client and streams through its async one, which the common pool runs. */
    @Test
    void wholeCallJoinsTheRequestAndTheStreamedCallArrivesApart() throws Exception {
        Served.readApart(Served.ask(Apps.MVC, "/spring-ai", 2), "gpt-test", 1);
    }
}
