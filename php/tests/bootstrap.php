<?php

declare(strict_types=1);

use Cortad\Tests\Support\Sink;

require __DIR__ . '/../vendor/autoload.php';

Sink::start();

putenv('CORTAD_API_KEY=' . Sink::KEY);
putenv('CORTAD_URL=' . Sink::origin());
// The header these apps' own gateway sets to the person it signed in, named to Cortad.
putenv('CORTAD_USER_HEADER=X-User-Id');
