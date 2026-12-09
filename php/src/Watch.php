<?php

declare(strict_types=1);

namespace Cortad;

use GuzzleHttp\Promise\Create;

/**
 * Watches one outbound request through a Guzzle handler stack: a model call's bytes, or another
 * request's method, host, path, status and timing while a turn is open. Of the headers, only the
 * response's content type and encoding are read; the request and the response go on exactly as they
 * were, apart from a streamed body, which is read through a decorator that keeps a copy.
 *
 * @internal
 */
final class Watch
{
    private const SEEN = 'cortad_watched';

    private function __construct(
        private readonly Turn $turn,
        private readonly ?Call $call,
        private readonly string $method,
        private readonly string $host,
        private readonly string $path,
        private readonly int $start,
        private readonly bool $stream,
        private readonly bool $readOnce,
    ) {
    }

    public static function middleware(): callable
    {
        return static fn (callable $handler): callable => static function ($request, array $options) use ($handler) {
            $watch = isset($options[self::SEEN]) ? null : Guard::run('outbound requests', static fn () => self::begin($request, $options));
            if ($watch === null) {
                return $handler($request, $options);
            }
            $options[self::SEEN] = true;
            try {
                $promise = $handler($watch->tapped($request), $options);
            } catch (\Throwable $error) {
                $watch->failed($error);
                throw $error;
            }

            return $promise->then(
                static fn ($response) => $watch->responded($response),
                static function ($reason) use ($watch) {
                    $watch->rejected($reason);

                    return Create::rejectionFor($reason);
                },
            );
        };
    }

    /** @param array<string, mixed> $options */
    private static function begin($request, array $options): ?self
    {
        $runtime = Runtime::get();
        if ($runtime->wire() === null) {
            return null;
        }
        $uri = $request->getUri();
        $host = $uri->getHost() . ($uri->getPort() !== null ? ':' . $uri->getPort() : '');
        $method = $request->getMethod();
        $model = ModelPath::matches($method, $uri->getPath(), $host);
        if (($turn = $runtime->turnFor($model)) === null) {
            return null;
        }
        $call = null;
        $readOnce = false;
        if ($model) {
            $call = new Call($host, $uri->getPath(), Clock::ms());
            $readOnce = !$request->getBody()->isSeekable();
            $readOnce || self::keepSent($request->getBody(), $call);
            if (!$turn->begin($call)) {
                $call->sent->take();

                return null;
            }
        }

        return new self($turn, $call, $method, $host, $uri->getPath(), Clock::ms(), ($options['stream'] ?? false) === true, $readOnce);
    }

    /** The request, with a body that cannot be read twice copying what is read from it as it goes. */
    public function tapped($request)
    {
        if (!$this->readOnce || $this->call === null) {
            return $request;
        }

        return Guard::run('outbound requests', fn () => $request->withBody(new TapBody($request->getBody(), $this->call)), $request);
    }

    /** A seekable request body is read once more and put back as it was. */
    private static function keepSent($body, Call $call): void
    {
        $position = $body->tell();
        $body->rewind();
        while (!$body->eof() && strlen($call->sent->bytes) < Limits::CALL) {
            $call->sent->add($body->read(65536), Limits::CALL);
        }
        $body->seek($position);
    }

    public function responded($response)
    {
        return Guard::run('outbound requests', fn () => $this->record($response, true), $response);
    }

    public function rejected($reason): void
    {
        Guard::run('outbound requests', function () use ($reason): void {
            $response = is_object($reason) && method_exists($reason, 'getResponse') ? $reason->getResponse() : null;
            if (is_object($response) && method_exists($response, 'getStatusCode')) {
                $this->record($response, false);
            } else {
                $this->failed($reason);
            }
        });
    }

    public function failed($reason): void
    {
        Guard::run('outbound requests', function () use ($reason): void {
            if ($this->call === null) {
                $this->step(0);

                return;
            }
            $message = $reason instanceof \Throwable ? $reason->getMessage() : (is_string($reason) ? $reason : 'no response');
            $this->call->fail('Error', substr((string) preg_replace('/\?\S*/', '', $message), 0, 500));
            $this->finish();
        });
    }

    /** What a streamed body gave, as the app read it. */
    public function got(string $bytes, bool $atEnd): void
    {
        Guard::run('outbound requests', function () use ($bytes, $atEnd): void {
            $this->call?->receive($bytes);
            if ($atEnd) {
                $this->finish();
            }
        });
    }

    public function closed(): void
    {
        Guard::run('outbound requests', function (): void {
            $this->call?->closedBeforeItsEnd();
            $this->finish();
        });
    }

    private function record($response, bool $mayTap)
    {
        if ($this->call === null) {
            $this->step($response->getStatusCode());

            return $response;
        }
        $call = $this->call;
        $call->status = $response->getStatusCode();
        $call->type = $response->getHeaderLine('Content-Type');
        $call->encoding = $response->getHeaderLine('Content-Encoding');
        $body = $response->getBody();
        if ($body->isSeekable() && !($mayTap && $this->stream)) {
            $this->keepGot($body, $call);
            $this->finish();

            return $response;
        }
        if (!$mayTap || $body->getSize() === 0) {
            $this->finish();

            return $response;
        }

        return $response->withBody(new TapStream($body, $this));
    }

    /** A body Guzzle has already received whole is read once more and put back. */
    private function keepGot($body, Call $call): void
    {
        $position = $body->tell();
        $body->rewind();
        while (!$body->eof() && strlen($call->got->bytes) < Limits::CALL) {
            $call->receive($body->read(65536));
        }
        $body->seek($position);
        $call->first = $call->first ?: Clock::ms();
    }

    private function step(int $status): void
    {
        $this->turn->addStep(['kind' => 'http', 'method' => $this->method, 'host' => $this->host, 'path' => $this->path, 'status' => $status, 'start' => $this->start, 'end' => Clock::ms()]);
    }

    private function finish(): void
    {
        if ($this->call !== null && $this->call->finish()) {
            $this->turn->callEnded();
        }
    }
}
