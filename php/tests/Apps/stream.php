<?php

declare(strict_types=1);

/* A plain PHP app that asks a model, then streams its answer to the person a word at a time. */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

Cortad::start();

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
(new Client(['handler' => $stack]))->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => 'Is my claim open?']]]]);

header('Content-Type: text/plain');
echo 'Your claim ';
flush();
usleep(700_000);
echo 'is open.';
