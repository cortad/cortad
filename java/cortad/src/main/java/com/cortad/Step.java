package com.cortad;

/** An outbound request that is not a model call: no body, header or query string, ever. */
record Step(String method, String host, String path, int status, long start, long end) {}
