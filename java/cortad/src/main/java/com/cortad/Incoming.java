package com.cortad;

/**
 * What a served request already carries that names the person and the conversation. These are the
 * only parts of a request Cortad reads; the adapters of each server hand them over when it ends.
 *
 * @param user the {@code X-User-Id} header
 * @param authorization the {@code Authorization} header, read for a token's subject and never kept
 * @param cookie the {@code Cookie} header, read for a session and the page tag's visit
 * @param visit the {@code X-Cortad-Visit} header
 * @param query the raw query string
 * @param path the request path
 */
public record Incoming(String user, String authorization, String cookie, String visit, String query, String path) {}
