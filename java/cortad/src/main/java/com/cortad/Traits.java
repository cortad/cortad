package com.cortad;

import java.lang.reflect.Array;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * What identify said of each person, laid on their later turns unmasked, since the app chose them to say
 * who the person is. Kept as plain data: maps, lists, strings, numbers and booleans, so whatever the app
 * handed over (a set, an array, an enum, an {@code Optional}) can be written as JSON and a later change
 * to it by the app changes nothing here.
 * Each call's traits are laid over the ones before. ponytail: at least the MOST_PEOPLE people identified
 * last, in two generations, as the npm package keeps them: a person identified joins the young one, and
 * when it fills the old one is dropped whole.
 */
final class Traits {
    private static final int MOST_PEOPLE = 10_000;
    private static final int MOST_DEPTH = 16;
    private static final Object GATE = new Object();
    private static Map<String, Map<String, Object>> young = new HashMap<>();
    private static Map<String, Map<String, Object>> old = new HashMap<>();

    private Traits() {}

    static void keep(String user, Map<String, ?> traits) {
        Map<String, Object> plain;
        try {
            plain = plainMap(traits, 0);
        } catch (RuntimeException changedWhileRead) {
            return;
        }
        synchronized (GATE) {
            Map<String, Object> was = held(user);
            Map<String, Object> merged = was == null ? new LinkedHashMap<>() : new LinkedHashMap<>(was);
            merged.putAll(plain);
            young.put(user, merged);
            if (young.size() >= MOST_PEOPLE) {
                old = young;
                young = new HashMap<>();
            }
        }
    }

    static Map<String, Object> of(String user) {
        synchronized (GATE) {
            return held(user);
        }
    }

    private static Map<String, Object> held(String user) {
        Map<String, Object> traits = young.get(user);
        return traits != null ? traits : old.get(user);
    }

    static void forget() {
        synchronized (GATE) {
            young = new HashMap<>();
            old = new HashMap<>();
        }
    }

    /** Plain data from any value. A value that cannot be read, or nests too deep, goes as masked text. */
    static Object plain(Object value, int depth) {
        if (value == null || value instanceof Boolean || value instanceof Number) {
            return value;
        }
        if (value instanceof CharSequence text) {
            return text.toString();
        }
        if (depth >= MOST_DEPTH) {
            return Mask.UNREADABLE;
        }
        try {
            if (value instanceof Optional<?> optional) {
                return plain(optional.orElse(null), depth + 1);
            }
            if (value instanceof Map<?, ?> map) {
                return plainMap(map, depth);
            }
            if (value instanceof Iterable<?> items) {
                List<Object> out = new ArrayList<>();
                items.forEach(item -> out.add(plain(item, depth + 1)));
                return out;
            }
            if (value.getClass().isArray()) {
                List<Object> out = new ArrayList<>();
                for (int i = 0, n = Array.getLength(value); i < n; i++) {
                    out.add(plain(Array.get(value, i), depth + 1));
                }
                return out;
            }
            return value.toString();
        } catch (RuntimeException unreadable) {
            return Mask.UNREADABLE;
        }
    }

    private static Map<String, Object> plainMap(Map<?, ?> map, int depth) {
        Map<String, Object> out = new LinkedHashMap<>();
        map.forEach((name, item) -> out.put(String.valueOf(name), plain(item, depth + 1)));
        return out;
    }
}
