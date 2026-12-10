package com.cortad;

import java.util.List;
import java.util.function.Function;

/**
 * What a served request already carries that names the person and the conversation. These are the
 * only parts of a request Cortad reads; the adapters of each server hand them over when it ends.
 *
 * @param signedIn the name of the user the app's own authentication put on the request
 * @param user the header {@code CORTAD_USER_HEADER} names, which the app's own gateway sets
 * @param cookie the {@code Cookie} header, read for the page tag's visit
 * @param visit the {@code X-Cortad-Visit} header, or else the {@code Content-Language} header, where the
 *     page tag carries its visit to the app's other hosts
 * @param query the raw query string
 * @param path the request path
 */
public record Incoming(String signedIn, String user, String cookie, String visit, String query, String path) {
    /**
     * What a request carries, its headers read by name with every value each was sent with: the one
     * {@code CORTAD_USER_HEADER} names and the page tag's visit (or Content-Language, which carries it), and no other. The named header sent
     * more than once names no one, as a gateway that appends leaves the client's copy ahead of its own.
     */
    public static Incoming of(String signedIn, Function<String, List<String>> headers, String cookie, String query, String path) {
        Wire wire = Config.wire();
        String named = wire == null || wire.userHeader.isEmpty() ? null : only(headers.apply(wire.userHeader));
        String visit = first(headers.apply("X-Cortad-Visit"));
        return new Incoming(signedIn, named, cookie, visit != null ? visit : first(headers.apply("Content-Language")), query, path);
    }

    private static String only(List<String> values) {
        return values != null && values.size() == 1 ? values.get(0) : null;
    }

    private static String first(List<String> values) {
        return values == null || values.isEmpty() ? null : values.get(0);
    }
}
