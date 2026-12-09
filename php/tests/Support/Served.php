<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

use Cortad\Inbound;
use Cortad\Runtime;

/** Runs an app's handler as one request it serves, then sends the turn as the process would. */
final class Served
{
    /**
     * @param array<string, string> $server what the web server told PHP of the request
     *
     * @return array{output: string, turns: list<array<string, mixed>>}
     */
    public static function request(\Closure $app, array $server = [], string $body = '', int $status = 200): array
    {
        $before = count(Sink::raw());
        ob_start();
        try {
            Runtime::get()->open(static fn (): Inbound => Inbound::fromServer($server, static fn (): string => $body));
            $app();
            Runtime::get()->finish($status);
            Runtime::get()->send();
        } finally {
            $output = (string) ob_get_clean();
        }

        return ['output' => $output, 'turns' => Sink::since($before)];
    }
}
