<?php

declare(strict_types=1);

/* Posts `{}` to the url it is given, as the sender does, and prints the status, or "none". */

use Cortad\Post;

require __DIR__ . '/../../vendor/autoload.php';

echo Post::send($argv[1], ['Content-Type' => 'application/json'], '{}') ?? 'none';
