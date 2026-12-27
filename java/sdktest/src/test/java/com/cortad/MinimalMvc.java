package com.cortad;

import java.util.Map;
import java.util.concurrent.Callable;
import org.apache.catalina.webresources.TomcatURLStreamHandlerFactory;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;

/**
 * A servlet app that has Cortad and Spring MVC and nothing else, started by a class loader that hides
 * every other library (see MinimalClasspathSdkTest). It sits in Cortad's package to point Cortad at the
 * stand-in server, which a process cannot do through its environment.
 */
public final class MinimalMvc implements Callable<Integer>, AutoCloseable {
    @SpringBootApplication(scanBasePackages = "com.cortad.minimal.mvc")
    public static class App {}

    private ConfigurableApplicationContext context;

    @Override
    public Integer call() {
        String origin = System.getProperty("cortad.test.origin");
        Config.environment = Map.of("CORTAD_API_KEY", Sink.KEY, "CORTAD_URL", origin, "CORTAD_USER_HEADER", "X-User-Id")::get;
        Wire.idleMillis = 5;
        // A second Tomcat in this process, which the test's own app already holds, may not register it again.
        TomcatURLStreamHandlerFactory.disable();
        context = new SpringApplicationBuilder(App.class).properties("server.port=0", "origin=" + origin).run();
        return Integer.parseInt(context.getEnvironment().getProperty("local.server.port"));
    }

    @Override
    public void close() {
        if (context != null) {
            context.close();
        }
    }
}
