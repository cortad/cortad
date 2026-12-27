package com.cortad.spring;

import java.util.Locale;

/** Shared by the servlet and reactive filters, which must not load each other's classes. */
final class ContentTypes {
    private ContentTypes() {}

    static boolean isJson(String contentType) {
        return contentType != null && contentType.toLowerCase(Locale.ROOT).contains("json");
    }
}
