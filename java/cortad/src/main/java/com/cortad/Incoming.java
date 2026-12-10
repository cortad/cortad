package com.cortad;

import java.util.function.UnaryOperator;

/**
 * What a served request already carries that names the person and the conversation. These are the
 * only parts of a request Cortad reads; the adapters of each server hand them over when it ends.
 *
 * @param signedIn the name of the user the app's own authentication put on the request
 * @param user the header {@code CORTAD_USER_HEADER} names, which the app's own gateway sets
 * @param cookie the {@code Cookie} header, read for the page tag's visit
 * @param visit the {@code X-Cortad-Visit} header
 * @param query the raw query string
 * @param path the request path
 */
public record Incoming(String signedIn, String user, String cookie, String visit, String query, String path) {
    /**
     * What a request carries, its headers read by name: the one {@code CORTAD_USER_HEADER} names and the
     * page tag's visit, and no other.
     */
    public static Incoming of(String signedIn, UnaryOperator<String> header, String cookie, String query, String path) {
        Wire wire = Config.wire();
        String named = wire == null || wire.userHeader.isEmpty() ? null : header.apply(wire.userHeader);
        return new Incoming(signedIn, named, cookie, header.apply("X-Cortad-Visit"), query, path);
    }
}
