<?php

declare(strict_types=1);

/* A plain PHP app that asks a model and then dies with an exception nobody caught. */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

Cortad::start();

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
(new Client(['handler' => $stack]))->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => 'Is my claim open? ana@example.com']]]]);

throw new RuntimeException('the app broke for ana@example.com');
