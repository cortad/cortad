<?php

declare(strict_types=1);

namespace Cortad;

use GuzzleHttp\Psr7\StreamDecoratorTrait;
use Psr\Http\Message\StreamInterface;

/**
 * A request body that cannot be read twice (a generator, a pump, an upload in flight), keeping a copy
 * of what the handler reads from it and returning every byte as the stream gave it.
 *
 * @internal
 */
final class TapBody implements StreamInterface
{
    use StreamDecoratorTrait;

    private StreamInterface $stream;

    public function __construct(StreamInterface $stream, private readonly Call $call)
    {
        $this->stream = $stream;
    }

    public function read($length): string
    {
        $bytes = $this->stream->read($length);
        Guard::run('outbound requests', fn () => $this->call->sent->add($bytes, Limits::CALL));

        return $bytes;
    }
}
