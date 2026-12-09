<?php

declare(strict_types=1);

/*
 * A plain PHP app that makes a model call from a shutdown function of its own, registered after
 * Cortad::start(), then answers: the turn still holds that call, and the response is finished first.
 */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

Cortad::start();

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
$client = new Client(['handler' => $stack]);
$ask = static fn () => $client->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => 'Is my claim open?']]]]);

$ask();
register_shutdown_function($ask);
echo 'Your claim is open.';
