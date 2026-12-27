package com.cortad.sdktest;

import com.cortad.Served;
import org.junit.jupiter.api.Test;

/** A RestClient and a WebClient made from Spring Boot's builders, as Spring AI 1 makes them. */
class SpringRestClientSdkTest {
    @Test
    void wholeAndStreamedCallsAreOneTurnWithNoLineOfCortad() throws Exception {
        Served.read(Served.ask(Apps.MVC, "/rest-client"), "gpt-test");
    }
}
