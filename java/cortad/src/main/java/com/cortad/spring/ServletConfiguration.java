package com.cortad.spring;

import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** A turn per request in a servlet app. Spring Boot registers a {@code Filter} bean for every path. */
@Configuration(proxyBeanMethods = false)
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
@ConditionalOnClass(name = "jakarta.servlet.Filter")
class ServletConfiguration {
    @Bean
    @ConditionalOnMissingBean
    CortadFilter cortadFilter() {
        return new CortadFilter();
    }
}
