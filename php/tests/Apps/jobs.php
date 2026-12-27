<?php

declare(strict_types=1);

/* A queue worker's two jobs: the first names its person and conversation, the second names no one. */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
$client = new Client(['handler' => $stack]);
$ask = static fn (string $question) => $client->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => $question]]]]);

Cortad::identify('alice', ['plan' => 'pro']);
Cortad::conversation('conv-alice-1');
$ask('job one');
Cortad::flush();
$ask('job two');
