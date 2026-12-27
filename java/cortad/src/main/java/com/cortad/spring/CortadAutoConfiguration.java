package com.cortad.spring;

import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.context.annotation.Import;

/**
 * Adding the dependency is the whole setup: each piece below turns on only where its framework is
 * present, and Cortad stays silent until {@code CORTAD_API_KEY} is set.
 */
@AutoConfiguration
@Import({ServletConfiguration.class, ReactiveConfiguration.class, ClientsConfiguration.class, SpringAiConfiguration.class,
    TasksConfiguration.class})
public class CortadAutoConfiguration {}
