package com.cortad.sdktest;

import com.cortad.Served;
import org.junit.jupiter.api.Test;

/** openai-java with its OkHttp client, the one line it needs, inside a Spring Boot web app. */
class OpenAiJavaSdkTest {
    @Test
    void wholeAndStreamedCallsAreOneTurn() throws Exception {
        Served.read(Served.ask(Apps.MVC, "/openai-java"), "gpt-test");
    }

    /** The SDK starts each asynchronous call on the common pool, which no request can follow. */
    @Test
    void asynchronousCallsArriveApartWholeAndStreamed() throws Exception {
        Served.readApart(Served.ask(Apps.MVC, "/openai-java-async", 2), "gpt-test", 0);
    }
}
