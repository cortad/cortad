package com.cortad;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class VisitTest {
    private static final String VISIT = "01937c4e-7b3c-7d4e-9f00-123456789abc";
    private static final String LANGUAGE = "x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc";

    private static String visit(String header, String language, String site, String cookie) {
        Map<String, List<String>> headers = new HashMap<>();
        put(headers, "X-Cortad-Visit", header);
        put(headers, "Content-Language", language);
        put(headers, "Sec-Fetch-Site", site);
        return Infer.read(Incoming.of(null, headers::get, cookie, null, "/chat"), null).visit();
    }

    private static void put(Map<String, List<String>> headers, String name, String value) {
        if (value != null) {
            headers.put(name, List.of(value));
        }
    }

    @Test
    void theVisitComesFromItsHeaderFromContentLanguageOrFromTheCookieUpToItsFirstDot() {
        assertEquals(VISIT, visit(VISIT, LANGUAGE, "same-site", "cortad_visit=1111bbbb.w.p"));
        assertEquals(VISIT, visit(null, "ar, " + LANGUAGE, "same-site", null));
        assertEquals(VISIT, visit(null, LANGUAGE, "same-origin", null));
        assertEquals("", visit(null, "x-cortad-" + VISIT, "same-site", null));
        assertEquals(VISIT, visit(null, "x-cortad-01937C4E-7B3C7D4E-9F001234-56789ABC", "same-site", "theme=dark; cortad_visit=" + VISIT + ".w1.p1"));
        assertEquals("", visit(null, LANGUAGE + "-0", "same-site", null));
        assertEquals("", visit(null, "en", "same-site", null));
    }

    @Test
    void contentLanguageIsReadOnlyAsTheTagsEntry() {
        assertEquals("", visit(null, "0f0e0d0c-aaaa", "same-site", null));
        assertEquals(VISIT, visit("NOT A VISIT", LANGUAGE, "same-site", null));
    }

    @Test
    void anotherSitesPageCannotAttachAVisit() {
        assertEquals("", visit(null, LANGUAGE, "cross-site", null));
        assertEquals("", visit(null, LANGUAGE, "none", null));
        assertEquals("1111bbbb", visit(null, LANGUAGE, null, "cortad_visit=1111bbbb.w.p"));
    }
}
