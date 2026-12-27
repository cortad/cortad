package com.cortad;

/** How a call or a request failed, as the wire carries it. */
record Problem(String name, String message, int status) {
    Problem(String name, String message) {
        this(name, message, 0);
    }
}
