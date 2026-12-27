package com.cortad.net;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.http.HttpClient;
import java.time.Duration;

/** The lifecycle methods JDK 21 added to {@link HttpClient}, reached by name so this compiles for 17. */
final class Newer {
    private Newer() {}

    static void call(HttpClient client, String name) {
        Method method = find(name);
        if (method != null) {
            invoke(client, method);
        }
    }

    static boolean isTerminated(HttpClient client) {
        Method method = find("isTerminated");
        return method != null && (boolean) invoke(client, method);
    }

    static boolean awaitTermination(HttpClient client, Duration duration) throws InterruptedException {
        try {
            Method method = HttpClient.class.getMethod("awaitTermination", Duration.class);
            return (boolean) method.invoke(client, duration);
        } catch (NoSuchMethodException before21) {
            return true;
        } catch (IllegalAccessException e) {
            throw new IllegalStateException(e);
        } catch (InvocationTargetException e) {
            if (e.getCause() instanceof InterruptedException interrupted) {
                throw interrupted;
            }
            throw rethrow(e);
        }
    }

    private static Method find(String name) {
        try {
            return HttpClient.class.getMethod(name);
        } catch (NoSuchMethodException before21) {
            return null;
        }
    }

    private static Object invoke(HttpClient client, Method method) {
        try {
            return method.invoke(client);
        } catch (IllegalAccessException e) {
            throw new IllegalStateException(e);
        } catch (InvocationTargetException e) {
            throw rethrow(e);
        }
    }

    private static RuntimeException rethrow(InvocationTargetException e) {
        if (e.getCause() instanceof RuntimeException runtime) {
            return runtime;
        }
        return new IllegalStateException(e.getCause());
    }
}
