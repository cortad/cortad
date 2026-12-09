<?php

declare(strict_types=1);

namespace Cortad\Tests\Apps\Laravel;

use Illuminate\Http\Client\Factory;
use Illuminate\Support\ServiceProvider;
use OpenAI\Laravel\Facades\OpenAI;

/** A small claims app: two routes that ask a model, one through Laravel's HTTP client and one through openai-php. */
final class AppProvider extends ServiceProvider
{
    private const QUESTION = 'Is my claim open?';

    public function boot(): void
    {
        $router = $this->app['router'];
        $router->post('/http', function (Factory $http) {
            foreach ([false, true] as $stream) {
                $http->withToken('sk-test')->withOptions(['stream' => $stream])
                    ->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['model' => 'gpt-test', 'stream' => $stream, 'messages' => [['role' => 'user', 'content' => self::QUESTION]]])
                    ->body();
            }

            return $this->answer();
        });
        $router->post('/openai', function () {
            $params = ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => self::QUESTION]]];
            OpenAI::chat()->create($params);
            foreach (OpenAI::chat()->createStreamed($params) as $chunk) {
            }

            return $this->answer();
        });
        $router->post('/broken', function (Factory $http) {
            $http->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => self::QUESTION]]]);

            throw new \RuntimeException('the claims app broke');
        });
        $router->get('/health', fn () => 'ok');
    }

    private function answer()
    {
        return response('Your claim is open.', 200, ['Content-Type' => 'text/plain; charset=utf-8']);
    }
}
