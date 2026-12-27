package com.cortad.spring;

import java.lang.reflect.Proxy;
import java.util.List;
import java.util.function.Consumer;
import org.springframework.beans.factory.support.BeanDefinitionBuilder;
import org.springframework.beans.factory.support.BeanDefinitionRegistry;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.ImportBeanDefinitionRegistrar;
import org.springframework.core.type.AnnotationMetadata;
import org.springframework.web.client.RestTemplate;
import org.springframework.util.ClassUtils;
import org.springframework.web.client.RestClient;
import org.springframework.web.reactive.function.client.WebClient;

/**
 * Watches the clients Spring Boot builds: every {@code RestClient}, {@code RestTemplate} and
 * {@code WebClient} made from its builders, which is how Spring AI 1 and LangChain4j's Spring clients
 * are made. Boot 3 and Boot 4 name the three customizer interfaces in different packages with the same
 * one method, so the beans are made for whichever the app has, and nothing here needs either on the
 * compile path.
 *
 * <p>The JVM verifies a class's every method when it loads it, and checking that a {@code ClientFilter}
 * is an {@code ExchangeFilterFunction} loads Spring WebFlux. Each framework's code therefore lives in a
 * class of its own that is not touched until its framework is known to be there.
 */
@Configuration(proxyBeanMethods = false)
@Import(ClientsConfiguration.Customizers.class)
class ClientsConfiguration {
    private static final List<String> REST_CLIENT = List.of(
            "org.springframework.boot.restclient.RestClientCustomizer",
            "org.springframework.boot.web.client.RestClientCustomizer");
    private static final List<String> REST_TEMPLATE = List.of(
            "org.springframework.boot.restclient.RestTemplateCustomizer",
            "org.springframework.boot.web.client.RestTemplateCustomizer");
    private static final List<String> WEB_CLIENT = List.of(
            "org.springframework.boot.webclient.WebClientCustomizer",
            "org.springframework.boot.web.reactive.function.client.WebClientCustomizer");

    private static final class RestClients {
        static void watch(Object builder) {
            ((RestClient.Builder) builder).requestInterceptor(new RestInterceptor());
        }

        /** RestTemplate is deprecated for removal in Spring 7; apps still make them, so they are still watched. */
        @SuppressWarnings("removal")
        static void watchTemplate(Object restTemplate) {
            ((RestTemplate) restTemplate).getInterceptors().add(new RestInterceptor());
        }
    }

    private static final class WebClients {
        static void watch(Object builder) {
            ((WebClient.Builder) builder).filter(new ClientFilter());
        }
    }

    static final class Customizers implements ImportBeanDefinitionRegistrar {
        @Override
        public void registerBeanDefinitions(AnnotationMetadata importing, BeanDefinitionRegistry registry) {
            ClassLoader loader = ClientsConfiguration.class.getClassLoader();
            if (ClassUtils.isPresent("org.springframework.web.client.RestClient", loader)) {
                register(registry, loader, REST_CLIENT, "cortadRestClientCustomizer", RestClients::watch);
                register(registry, loader, REST_TEMPLATE, "cortadRestTemplateCustomizer", RestClients::watchTemplate);
            }
            if (ClassUtils.isPresent("org.springframework.web.reactive.function.client.WebClient", loader)) {
                register(registry, loader, WEB_CLIENT, "cortadWebClientCustomizer", WebClients::watch);
            }
        }

        @SuppressWarnings("unchecked")
        private static void register(BeanDefinitionRegistry registry, ClassLoader loader, List<String> candidates,
                String name, Consumer<Object> customize) {
            for (String candidate : candidates) {
                if (ClassUtils.isPresent(candidate, loader)) {
                    Class<Object> type = (Class<Object>) ClassUtils.resolveClassName(candidate, loader);
                    registry.registerBeanDefinition(name, BeanDefinitionBuilder
                            .genericBeanDefinition(type, () -> customizer(loader, type, customize))
                            .getBeanDefinition());
                    return;
                }
            }
        }

        /** An instance of the customizer interface, whose one method hands its argument to customize. */
        private static Object customizer(ClassLoader loader, Class<?> type, Consumer<Object> customize) {
            return Proxy.newProxyInstance(loader, new Class<?>[] {type}, (proxy, method, args) -> switch (method.getName()) {
                case "customize" -> {
                    customize.accept(args[0]);
                    yield null;
                }
                case "hashCode" -> System.identityHashCode(proxy);
                case "equals" -> proxy == args[0];
                default -> type.getSimpleName() + " of Cortad";
            });
        }
    }
}
