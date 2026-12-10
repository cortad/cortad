package com.cortad;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.LinkedHashMap;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.util.HexFormat;

/**
 * What the key gives each request: its id, a time, a nonce used once and an HMAC over them and the
 * body, keyed with the key's SHA-256, which is all Cortad stores. The key never leaves.
 */
final class Signing {
    private static final String VERSION = "1";
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final HexFormat HEX = HexFormat.of();

    private Signing() {}

    static Map<String, String> headers(String key, byte[] body) {
        try {
            byte[] nonceBytes = new byte[16];
            RANDOM.nextBytes(nonceBytes);
            String nonce = HEX.formatHex(nonceBytes);
            String timestamp = Long.toString(System.currentTimeMillis());
            String keyDigest = HEX.formatHex(sha256(key.getBytes(StandardCharsets.UTF_8)));
            String signed = "v" + VERSION + "." + timestamp + "." + nonce + "." + HEX.formatHex(sha256(body));
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(keyDigest.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            Map<String, String> out = new LinkedHashMap<>();
            out.put("X-Cortad-Key", key.substring(0, Config.KEY_PREFIX.length() + 8));
            out.put("X-Cortad-Timestamp", timestamp);
            out.put("X-Cortad-Nonce", nonce);
            out.put("X-Cortad-Signature", "v" + VERSION + "=" + HEX.formatHex(mac.doFinal(signed.getBytes(StandardCharsets.UTF_8))));
            return out;
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HMAC-SHA256 is part of every Java runtime", e);
        }
    }

    /**
     * What the app's id for a person or a conversation leaves as: an HMAC keyed with the API key, of which
     * Cortad keeps only the SHA-256, so no one there can test a guessed id (an email, a phone number).
     */
    static String digest(String key, String kind, String id) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HEX.formatHex(mac.doFinal(("cortad:" + kind + ":" + id).getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HMAC-SHA256 is part of every Java runtime", e);
        }
    }

    static byte[] sha256(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("SHA-256 is part of every Java runtime", e);
        }
    }
}
