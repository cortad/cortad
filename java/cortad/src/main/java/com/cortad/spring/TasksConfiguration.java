package com.cortad.spring;

import com.cortad.Cortad;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.task.TaskDecorator;

/**
 * Spring Boot hands one {@code TaskDecorator} bean to the executors it builds, which run what Spring
 * MVC does after the request thread has returned and what {@code @Async} runs. This one carries the turn
 * to them. An app with a decorator of its own keeps it, and carries the turn itself with
 * {@code Cortad.carry}.
 */
@Configuration(proxyBeanMethods = false)
class TasksConfiguration {
    @Bean
    @ConditionalOnMissingBean(TaskDecorator.class)
    TaskDecorator cortadTaskDecorator() {
        return Cortad::carry;
    }
}
