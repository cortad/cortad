package com.cortad.sdktest;

import com.cortad.Node;
import com.cortad.Served;
import java.io.File;
import java.net.MalformedURLException;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.Test;

/**
 * The README says the dependency is the whole setup, so an app that has only the web framework it
 * uses must start and be watched. The JVM verifies a class's every method when it loads it, and a
 * method that names a class the app lacks fails the whole app at start, so each app here runs in a
 * class loader that hides the libraries it does not have.
 */
class MinimalClasspathSdkTest {
    private static final List<String> NO_AI_OR_OKHTTP = List.of(
            "okhttp", "okio", "spring-ai-", "langchain4j", "openai-java");
    private static final List<String> NO_WEBFLUX = concat(NO_AI_OR_OKHTTP, List.of(
            "spring-webflux", "reactor-", "reactive-streams", "netty-", "spring-boot-webflux", "spring-boot-webclient",
            "spring-boot-starter-webflux", "spring-boot-starter-webclient", "spring-boot-reactor", "spring-boot-starter-reactor",
            "spring-boot-http-codec"));
    private static final List<String> NO_SERVLET = concat(NO_AI_OR_OKHTTP, List.of(
            "jakarta.servlet-api", "tomcat-embed", "spring-webmvc", "spring-boot-webmvc", "spring-boot-starter-webmvc",
            "spring-boot-starter-web-", "spring-boot-starter-tomcat", "spring-boot-tomcat", "spring-boot-servlet"));

    private static List<String> concat(List<String> a, List<String> b) {
        return java.util.stream.Stream.concat(a.stream(), b.stream()).toList();
    }

    /** The test class path less the libraries named; they and Spring's are loaded by this loader alone. */
    private static ClassLoader without(List<String> hidden) {
        URL[] kept = Arrays.stream(System.getProperty("java.class.path").split(File.pathSeparator))
                .filter(entry -> hidden.stream().noneMatch(prefix -> Path.of(entry).getFileName().toString().startsWith(prefix)))
                .map(MinimalClasspathSdkTest::url)
                .toArray(URL[]::new);
        return new URLClassLoader(kept, ClassLoader.getPlatformClassLoader());
    }

    private static URL url(String entry) {
        try {
            return new File(entry).toURI().toURL();
        } catch (MalformedURLException e) {
            throw new IllegalStateException(entry, e);
        }
    }

    private static void run(String app, List<String> hidden) throws Exception {
        ClassLoader loader = without(hidden);
        Thread thread = Thread.currentThread();
        ClassLoader before = thread.getContextClassLoader();
        System.setProperty("cortad.test.origin", Node.ORIGIN);
        thread.setContextClassLoader(loader);
        try {
            Object started = Class.forName(app, true, loader).getDeclaredConstructor().newInstance();
            try {
                int port = (Integer) ((Callable<?>) started).call();
                thread.setContextClassLoader(before);
                Served.read(Served.ask(port, "/chat"), "gpt-test");
            } finally {
                ((AutoCloseable) started).close();
            }
        } finally {
            thread.setContextClassLoader(before);
        }
    }

    @Test
    void aServletAppWithoutWebFluxStartsAndItsRestClientIsWatchedWithNoLineOfCortad() throws Exception {
        run("com.cortad.MinimalMvc", NO_WEBFLUX);
    }

    @Test
    void aReactiveAppWithoutTheServletApiStartsAndItsWebClientIsWatchedWithNoLineOfCortad() throws Exception {
        run("com.cortad.MinimalReactive", NO_SERVLET);
    }
}
