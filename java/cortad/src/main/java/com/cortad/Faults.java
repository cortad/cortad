package com.cortad;

import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * A fault of Cortad's own stays out of the app: the part it happened in stops watching and says so
 * once, and the app's work goes on as if Cortad were not there.
 */
final class Faults {
    private static final Set<String> STOPPED = ConcurrentHashMap.newKeySet();

    private Faults() {}

    static boolean stopped(String part) {
        return !STOPPED.isEmpty() && STOPPED.contains(part);
    }

    static void stop(String part, Throwable fault) {
        STOPPED.add(part);
        Config.warn(part, "Deming could not watch this app's " + part + " (" + fault + "); everything else is watched.");
    }

    static void reset() {
        STOPPED.clear();
    }
}
