<?php

declare(strict_types=1);

namespace Cortad\Laravel;

use Composer\InstalledVersions;
use Cortad\Cortad;
use GuzzleHttp\Client as Guzzle;
use GuzzleHttp\HandlerStack;
use Illuminate\Contracts\Foundation\Application;
use OpenAI\Contracts\ClientContract;

/**
 * openai-php/laravel builds its own Guzzle client inside its binding, with nothing to hook. Its
 * binding is extended to build the same client from the same config with Cortad's middleware on its
 * handler stack, for the one release whose provider this was written against; any other release
 * keeps its own client and takes the line in the README.
 */
final class OpenAiClient
{
    private const PACKAGE = 'openai-php/laravel';

    public static function extendBinding(Application $app): void
    {
        if (self::readable()) {
            $app->extend(ClientContract::class, static fn ($client, $app) => self::watched($app['config']) ?? $client);
        }
    }

    private static function readable(): bool
    {
        if (!class_exists(InstalledVersions::class) || !InstalledVersions::isInstalled(self::PACKAGE) || !interface_exists(ClientContract::class)) {
            return false;
        }
        $version = (string) InstalledVersions::getVersion(self::PACKAGE);

        return version_compare($version, '0.22', '>=') && version_compare($version, '0.23', '<');
    }

    private static function watched($config): ?object
    {
        $key = $config->get('openai.api_key');
        $organization = $config->get('openai.organization');
        if (!is_string($key) || ($organization !== null && !is_string($organization))) {
            return null;
        }
        $stack = HandlerStack::create();
        $stack->push(Cortad::guzzle());
        $factory = \OpenAI::factory()
            ->withApiKey($key)
            ->withOrganization($organization)
            ->withHttpClient(new Guzzle(['timeout' => $config->get('openai.request_timeout', 30), 'handler' => $stack]));
        if (is_string($project = $config->get('openai.project'))) {
            $factory->withProject($project);
        }
        if (is_string($baseUri = $config->get('openai.base_uri'))) {
            $factory->withBaseUri($baseUri);
        }

        return $factory->make();
    }
}
