<?php

declare(strict_types=1);

namespace Cortad\Laravel;

use Closure;
use Cortad\Inbound;
use Cortad\Limits;
use Cortad\Runtime;

/** Opens a turn for each request on its way in, and sends it once the response has gone. */
final class OpenTurn
{
    public function handle($request, Closure $next)
    {
        Runtime::get()->open(static fn (): Inbound => Inbound::fromServer(
            $request->server->all(),
            static fn (): string => substr($request->getContent(), 0, Limits::BODY + 1),
        ));

        return $next($request);
    }

    public function terminate($request, $response): void
    {
        $runtime = Runtime::get();
        $runtime->finish($response->getStatusCode());
        $runtime->send();
    }
}
