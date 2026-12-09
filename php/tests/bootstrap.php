<?php

declare(strict_types=1);

use Cortad\Tests\Support\Sink;

require __DIR__ . '/../vendor/autoload.php';

Sink::start();

putenv('CORTAD_API_KEY=' . Sink::KEY);
putenv('CORTAD_URL=' . Sink::origin());
