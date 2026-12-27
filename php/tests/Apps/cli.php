<?php

declare(strict_types=1);

/* A queue worker's job: two model calls outside any request, for a person it names, and no flush. */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
$client = new Client(['handler' => $stack]);

Cortad::identify('worker-1', ['plan' => 'pro']);
Cortad::conversation('job-9');
foreach (['first', 'second'] as $question) {
    $client->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => $question]]]]);
}
