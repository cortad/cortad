<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

/**
 * The claims app under Apps/Laravel, set up as `composer install` would leave it: its vendor holds
 * the manifest of the packages installed, which is where Laravel's own package discovery reads each
 * package's `extra.laravel.providers` from. The entries are the packages' real ones.
 */
final class LaravelApp
{
    public const ROOT = __DIR__ . '/../Apps/Laravel';

    public static function install(): void
    {
        $root = dirname(__DIR__, 2);
        $installed = json_decode((string) file_get_contents("{$root}/vendor/composer/installed.json"), true, 512, JSON_THROW_ON_ERROR)['packages'];
        $ours = json_decode((string) file_get_contents("{$root}/composer.json"), true, 512, JSON_THROW_ON_ERROR);
        $packages = [['name' => $ours['name'], 'extra' => $ours['extra']]];
        foreach ($installed as $package) {
            if ($package['name'] === 'openai-php/laravel') {
                $packages[] = ['name' => $package['name'], 'extra' => $package['extra']];
            }
        }
        @mkdir(self::ROOT . '/vendor/composer', 0777, true);
        @mkdir(self::ROOT . '/bootstrap/cache', 0777, true);
        file_put_contents(self::ROOT . '/vendor/composer/installed.json', json_encode(['packages' => $packages]));
        array_map('unlink', glob(self::ROOT . '/bootstrap/cache/*.php') ?: []);
    }

    /** Every line of the app's own files, which is where a Cortad line would be. */
    public static function source(): string
    {
        $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator(self::ROOT, \FilesystemIterator::SKIP_DOTS));
        $source = '';
        foreach ($files as $file) {
            if ($file->getExtension() === 'php' && !str_contains($file->getPathname(), '/vendor/') && !str_contains($file->getPathname(), '/bootstrap/cache/')) {
                $source .= file_get_contents($file->getPathname());
            }
        }

        return $source;
    }
}
