<?php

use Cortad\Tests\Apps\Laravel\AppProvider;
use Illuminate\Support\ServiceProvider;

return [
    'name' => 'claims',
    'env' => 'production',
    'debug' => false,
    'key' => 'base64:' . base64_encode(str_repeat('k', 32)),
    'cipher' => 'AES-256-CBC',
    'timezone' => 'UTC',
    'providers' => ServiceProvider::defaultProviders()->merge([AppProvider::class])->toArray(),
    'aliases' => [],
];
