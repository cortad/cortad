<?php

declare(strict_types=1);

namespace Cortad\Tests\Support;

use GuzzleHttp\Promise\FulfilledPromise;
use GuzzleHttp\Promise\RejectedPromise;
use GuzzleHttp\Psr7\Response;
use Psr\Http\Message\RequestInterface;

/** A Guzzle handler that answers from memory and keeps what it was given. */
final class Stub
{
    /** @var list<array{request: RequestInterface, body: string, position: int, options: array<string, mixed>}> */
    public array $received = [];

    /** @param \Closure(RequestInterface, array<string, mixed>): mixed $answer a Response, or an exception to reject with */
    public function __construct(private readonly \Closure $answer)
    {
    }

    public static function responding(Response $response): self
    {
        return new self(static fn () => $response);
    }

    public function __invoke(RequestInterface $request, array $options)
    {
        $body = $request->getBody();
        $position = $body->isSeekable() ? $body->tell() : -1;
        $this->received[] = ['request' => $request, 'body' => (string) $body, 'position' => $position, 'options' => $options];
        $answer = ($this->answer)($request, $options);

        return $answer instanceof \Throwable ? new RejectedPromise($answer) : new FulfilledPromise($answer);
    }
}
