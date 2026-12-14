<?php

declare(strict_types=1);

/*
 * A plain PHP app that asks a model, whole and streamed, through Guzzle alone, then answers the person.
 * The one Cortad line is Cortad::start() and the middleware on the stack.
 */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

Cortad::start();

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
$client = new Client(['handler' => $stack]);

$url = getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions';
$messages = [['role' => 'user', 'content' => 'Is my claim open?']];
$client->post($url, ['json' => ['model' => 'gpt-test', 'messages' => $messages]]);
(string) $client->post($url, ['json' => ['model' => 'gpt-test', 'stream' => true, 'messages' => $messages], 'stream' => true])->getBody();

header('Content-Type: text/plain; charset=utf-8');
echo 'Your claim is open.';
