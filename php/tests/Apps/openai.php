<?php

declare(strict_types=1);

/*
 * A plain PHP app that asks a model, whole and streamed, through openai-php/client on the Guzzle client
 * it takes, then answers the person. The one Cortad line is Cortad::start() and the middleware on the stack.
 */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

Cortad::start();

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
$client = OpenAI::factory()
    ->withApiKey('sk-test')
    ->withBaseUri(getenv('PROVIDER_ORIGIN') . '/openai/v1')
    ->withHttpClient(new Client(['handler' => $stack]))
    ->make();

$params = ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => 'Is my claim open?']]];
$client->chat()->create($params);
foreach ($client->chat()->createStreamed($params) as $chunk) {
}

header('Content-Type: text/plain; charset=utf-8');
echo 'Your claim is open.';
