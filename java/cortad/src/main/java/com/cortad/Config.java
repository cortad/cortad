package com.cortad;

import java.net.URI;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.UnaryOperator;

/**
 * Whether Cortad is on, and where it sends. A missing key is looked for again a second later, so an
 * app that loads its .env after starting is still seen; a wrong key or address is said once and stays
 * off, so an environment variable can never send a conversation somewhere else.
 */
final class Config {
    static final String KEY_PREFIX = "ct_ing_";

    private static final String[] RELEASE_VARS = {
        "VERCEL_GIT_COMMIT_SHA", "CF_PAGES_COMMIT_SHA", "RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA",
        "SOURCE_VERSION", "GITHUB_SHA", "K_REVISION"};
    private static final long LOOK_AGAIN_NANOS = 1_000_000_000L;

    /** The process environment; a test swaps it because Java cannot set a variable in its own process. */
    static volatile UnaryOperator<String> environment = System::getenv;

    private static final AtomicReference<Wire> CURRENT = new AtomicReference<>();
    private static final AtomicBoolean REFUSED = new AtomicBoolean();
    private static volatile boolean looked;
    private static volatile long lookAfter;
    private static final Map<String, Boolean> WARNED = new ConcurrentHashMap<>();

    private Config() {}

    static Wire wire() {
        Wire current = CURRENT.get();
        if (current != null) {
            return current;
        }
        return REFUSED.get() || waiting() ? null : look();
    }

    private static boolean waiting() {
        return looked && System.nanoTime() - lookAfter < 0;
    }

    /** Reads the environment once at a time, so a burst of first requests all see the same answer. */
    private static synchronized Wire look() {
        Wire current = CURRENT.get();
        if (current != null || REFUSED.get() || waiting()) {
            return current;
        }
        try {
            String key = env("CORTAD_API_KEY");
            if (key.isEmpty() || truthy(env("CORTAD_DISABLED"))) {
                return null;
            }
            if (!key.startsWith(KEY_PREFIX) || key.length() < KEY_PREFIX.length() + 8) {
                refuse("CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.");
                return null;
            }
            String api = api(env("CORTAD_URL"));
            if (api.isEmpty()) {
                refuse("CORTAD_URL is not Cortad, so Deming is off.");
                return null;
            }
            CURRENT.compareAndSet(null, new Wire(api + "/v1/turns", key, release(), userHeader(), health()));
            return CURRENT.get();
        } finally {
            looked = true;
            lookAfter = System.nanoTime() + LOOK_AGAIN_NANOS;
        }
    }

    /**
     * The header the app's own gateway sets to the person it signed in, where the app names one in
     * CORTAD_USER_HEADER; empty when it names none. A client can send any header, so none is read unless
     * the app says so.
     */
    private static String userHeader() {
        String name = env("CORTAD_USER_HEADER").strip();
        if (name.isEmpty() || name.matches("[A-Za-z0-9-]{1,64}")) {
            return name;
        }
        warn("user header", "CORTAD_USER_HEADER is not a header name, so no person is read from requests.");
        return "";
    }

    /**
     * CORTAD_MASK=health masks a health conversation's identifiers too ({@link Health}). Any other value
     * turns it on as well, with a warning: a misspelled opt-in must not send what it meant to mask.
     */
    private static boolean health() {
        String value = env("CORTAD_MASK").strip().toLowerCase(Locale.ROOT);
        if (value.isEmpty()) {
            return false;
        }
        if (!value.equals("health")) {
            warn("mask", "CORTAD_MASK is set but is not \"health\", so health masking is on anyway. Set it to health to silence this, or unset it to turn masking off.");
        }
        return true;
    }

    static boolean on() {
        return wire() != null;
    }

    static void refuse(String why) {
        REFUSED.set(true);
        warn(why, why);
    }

    /** Said once per kind, on stderr, never into the app's own logging. */
    static void warn(String kind, String message) {
        if (WARNED.putIfAbsent(kind, Boolean.TRUE) == null) {
            System.err.println("cortad: " + message);
        }
    }

    /** Stops the wire after its key was refused, until the app restarts with a valid one. */
    static void turnOff(Wire wire) {
        CURRENT.compareAndSet(wire, null);
    }

    /** Cortad, or this machine for a review copy. Anything else is refused. */
    static String api(String raw) {
        String url = raw == null || raw.isEmpty() ? "https://cortad.com" : raw;
        URI u;
        try {
            u = URI.create(url);
        } catch (IllegalArgumentException malformed) {
            return "";
        }
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        boolean web = scheme.equals("http") || scheme.equals("https");
        boolean ours = scheme.equals("https") && (host.equals("cortad.com") || host.endsWith(".cortad.com"));
        boolean local = web && (host.equals("localhost") || host.equals("127.0.0.1") || host.equals("[::1]"));
        if (u.getRawUserInfo() != null || !(ours || local)) {
            return "";
        }
        return scheme + "://" + u.getRawAuthority() + "/api";
    }

    private static String release() {
        for (String name : RELEASE_VARS) {
            String value = env(name);
            if (!value.isEmpty()) {
                return value;
            }
        }
        return "";
    }

    private static String env(String name) {
        String value = environment.apply(name);
        return value == null ? "" : value;
    }

    private static boolean truthy(String v) {
        String lower = v.toLowerCase(Locale.ROOT);
        return lower.equals("1") || lower.equals("true") || lower.equals("yes");
    }

    /** Puts everything back as a process starts; for tests. */
    static void reset() {
        Wire wire = CURRENT.getAndSet(null);
        if (wire != null) {
            wire.discard();
        }
        Buffer.forget();
        REFUSED.set(false);
        looked = false;
        WARNED.clear();
        Turn.forgetLocal();
        Faults.reset();
    }
}
