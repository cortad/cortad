package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class VisitTest {
    private static final String VISIT = "01938f2a-7b3c-7d4e-9f00-123456789abc";

    private static String visit(String header, String cookie) {
        return Infer.read(new Incoming(null, null, cookie, header, null, "/chat"), null).visit();
    }

    @Test
    void theVisitComesFromItsHeaderFromContentLanguageOrFromTheCookieUpToItsFirstDot() {
        assertEquals(VISIT, visit(VISIT, "cortad_visit=1111bbbb.w.p"));
        assertEquals(VISIT, visit("ar, x-cortad-" + VISIT, null));
        assertEquals(VISIT, visit("x-cortad-nope!", "theme=dark; cortad_visit=" + VISIT + ".w1.p1"));
        assertEquals("", visit("en", null));
    }
}
