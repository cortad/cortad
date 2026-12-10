package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class VisitTest {
    private static final String VISIT = "01937c4e-7b3c-7d4e-9f00-123456789abc";
    private static final String LANGUAGE = "x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc";

    private static String visit(String header, String cookie) {
        return Infer.read(new Incoming(null, null, cookie, header, null, "/chat"), null).visit();
    }

    @Test
    void theVisitComesFromItsHeaderFromContentLanguageOrFromTheCookieUpToItsFirstDot() {
        assertEquals(VISIT, visit(VISIT, "cortad_visit=1111bbbb.w.p"));
        assertEquals(VISIT, visit("ar, " + LANGUAGE, null));
        assertEquals("", visit("x-cortad-" + VISIT, null));
        assertEquals(VISIT, visit("x-cortad-01937C4E-7B3C7D4E-9F001234-56789ABC", "theme=dark; cortad_visit=" + VISIT + ".w1.p1"));
        assertEquals("", visit(LANGUAGE + "-0", null));
        assertEquals("", visit("en", null));
    }
}
