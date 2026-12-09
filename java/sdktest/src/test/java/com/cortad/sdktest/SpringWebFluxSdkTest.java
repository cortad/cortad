package com.cortad.sdktest;

import com.cortad.Served;
import org.junit.jupiter.api.Test;

/** A WebFlux app on Netty: a WebClient from Boot's builder, no thread to hold the request. */
class SpringWebFluxSdkTest {
    @Test
    void wholeAndStreamedCallsAreOneTurnThroughTheReactorContext() throws Exception {
        Served.read(Served.ask(Apps.REACTIVE, "/web-client"), "gpt-test");
    }
}
