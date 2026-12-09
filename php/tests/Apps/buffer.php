<?php

declare(strict_types=1);

/*
 * A plain PHP app that renders a view the way Blade does: it opens its own output buffer, makes a model
 * call inside it, and takes the buffer back with ob_get_clean(). What it took is what it then writes.
 */

use Cortad\Cortad;
use GuzzleHttp\Client;
use GuzzleHttp\HandlerStack;

require __DIR__ . '/../../vendor/autoload.php';

Cortad::start();

$stack = HandlerStack::create();
$stack->push(Cortad::guzzle());
$client = new Client(['handler' => $stack]);

header('Content-Type: text/plain');
ob_start();
echo 'A';
$client->post(getenv('PROVIDER_ORIGIN') . '/openai/v1/chat/completions', ['json' => ['model' => 'gpt-test', 'messages' => [['role' => 'user', 'content' => 'Is my claim open?']]]]);
echo 'B';
$taken = ob_get_clean();
echo '[', $taken, ']';
