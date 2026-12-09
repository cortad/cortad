package com.cortad.sdktest;

import com.cortad.Served;
import org.junit.jupiter.api.Test;

/** LangChain4j's OpenAI models over its JDK HTTP client, with the one line it needs. */
class LangChain4jJdkSdkTest {
    @Test
    void wholeAndStreamedCallsAreOneTurn() throws Exception {
        Served.read(Served.ask(Apps.MVC, "/langchain4j-jdk"), "gpt-test");
    }
}
