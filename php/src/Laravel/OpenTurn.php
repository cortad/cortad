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
        $runtime->signedIn(self::signedIn());
        $runtime->finish($response->getStatusCode());
        $runtime->send();
    }

    /**
     * The id of the user Laravel's guard already resolved for this request. One it never resolved is not
     * loaded here, and an app with no guard has no one signed in.
     */
    private static function signedIn(): string
    {
        try {
            $guard = app('auth')->guard();

            return $guard->hasUser() ? (string) $guard->id() : '';
        } catch (\Throwable) {
            return '';
        }
    }
}
