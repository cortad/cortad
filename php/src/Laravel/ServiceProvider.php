<?php

declare(strict_types=1);

namespace Cortad\Laravel;

use Cortad\Cortad;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Http\Client\Factory;
use Illuminate\Support\ServiceProvider as BaseServiceProvider;

/** Found by package discovery: installing the package is the whole setup. */
final class ServiceProvider extends BaseServiceProvider
{
    public function boot(): void
    {
        $this->callAfterResolving(Kernel::class, static function ($kernel): void {
            if (method_exists($kernel, 'prependMiddleware')) {
                $kernel->prependMiddleware(OpenTurn::class);
            }
        });
        $this->callAfterResolving(Factory::class, static function ($http): void {
            if (method_exists($http, 'globalMiddleware')) {
                $http->globalMiddleware(Cortad::guzzle());
            }
        });
        OpenAiClient::extendBinding($this->app);
    }
}
