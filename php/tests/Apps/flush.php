<?php

declare(strict_types=1);

/* A plain PHP app that asks a model, then streams server-sent events with ob_flush() and flush(). */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

Cortad::start();

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
(new Client(['handler' => $stack]))->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => 'Is my claim open?']]]]);

header('Content-Type: text/event-stream');
echo "data: one\n\n";
if (ob_get_level() > 0) {
    ob_flush();
}
flush();
usleep(700_000);
echo "data: two\n\n";
