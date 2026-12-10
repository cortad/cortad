<?php

declare(strict_types=1);

namespace Cortad\Tests\Apps\Laravel;

use Illuminate\Auth\GenericUser;
use Illuminate\Http\Client\Factory;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\ServiceProvider;
use OpenAI\Laravel\Facades\OpenAI;

/**
 * A small claims app: routes that ask a model, through Laravel's HTTP client and through openai-php, and
 * one behind sign-in, whose guard knows every caller as member 42.
 */
final class AppProvider extends ServiceProvider
{
    private const QUESTION = 'Is my claim open?';

    public function boot(): void
    {
        Auth::viaRequest('member', static fn () => new GenericUser(['id' => 42]));
        $router = $this->app['router'];
        $router->post('/mine', function (Request $request, Factory $http) {
            $request->user();

            return $this->ask($http);
        });
        $router->post('/http', fn (Factory $http) => $this->ask($http));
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

    private function ask(Factory $http)
    {
        foreach ([false, true] as $stream) {
            $http->withToken('sk-test')->withOptions(['stream' => $stream])
                ->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['model' => 'gpt-test', 'stream' => $stream, 'messages' => [['role' => 'user', 'content' => self::QUESTION]]])
                ->body();
        }

        return $this->answer();
    }

    private function answer()
    {
        return response('Your claim is open.', 200, ['Content-Type' => 'text/plain; charset=utf-8']);
    }
}
