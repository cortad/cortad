package com.cortad.sdktest;

import com.cortad.Served;
import com.cortad.Sink;
import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

/** Work Spring MVC runs on its own executor after the request thread has returned. */
class SpringMvcAsyncSdkTest {
    @Test
    void aCallInsideACallableJoinsTheRequest() throws Exception {
        var turns = Served.ask(Apps.MVC, "/callable");
        assertEquals(1, turns.size(), turns.toString());
        assertEquals(1, turns.get(0).at("calls").items().size(), turns.toString());
        assertEquals(Sink.digest("conversation", "conv-java-1"), turns.get(0).text("conversation"), turns.toString());
        assertEquals(Served.ANSWER, turns.get(0).text("output"), turns.toString());
    }
}
