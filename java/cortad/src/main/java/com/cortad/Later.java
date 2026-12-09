package com.cortad;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/** Runs something once after a delay, on a thread of Cortad's own. */
final class Later {
    private static final class Timer {
        static final ScheduledExecutorService INSTANCE = Executors.newSingleThreadScheduledExecutor(task -> {
            Thread t = new Thread(task, "cortad-timer");
            t.setDaemon(true);
            return t;
        });
    }

    private Later() {}

    static void after(long millis, Runnable task) {
        Timer.INSTANCE.schedule(task, millis, TimeUnit.MILLISECONDS);
    }
}
