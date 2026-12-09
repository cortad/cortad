package com.cortad.sdktest;

import com.cortad.Served;
import org.junit.jupiter.api.Test;

/** A RestTemplate made from Spring Boot's builder. */
class SpringRestTemplateSdkTest {
    @Test
    void wholeAndStreamedCallsAreOneTurnWithNoLineOfCortad() throws Exception {
        Served.read(Served.ask(Apps.MVC, "/rest-template"), "gpt-test");
    }
}
