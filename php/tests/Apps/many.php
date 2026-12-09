<?php

declare(strict_types=1);

/* A worker that makes more model calls than a batch holds, outside any request, and says how long its own work took. */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
$client = new Client(['handler' => $stack]);

$start = hrtime(true);
for ($i = 0; $i < 55; $i++) {
    $client->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => "call {$i}"]]]]);
}
echo (hrtime(true) - $start) / 1e9;
