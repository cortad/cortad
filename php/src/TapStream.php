<?php

declare(strict_types=1);

namespace Cortad;

use GuzzleHttp\Psr7\StreamDecoratorTrait;
use Psr\Http\Message\StreamInterface;

/**
 * A streamed response body that tells Cortad what the app reads from it, and returns every byte
 * exactly as the stream gave it.
 *
 * @internal
 */
final class TapStream implements StreamInterface
{
    use StreamDecoratorTrait;

    private StreamInterface $stream;

    public function __construct(StreamInterface $stream, private readonly Watch $watch)
    {
        $this->stream = $stream;
    }

    public function read($length): string
    {
        $bytes = $this->stream->read($length);
        $this->watch->got($bytes, $this->stream->eof());

        return $bytes;
    }

    public function close(): void
    {
        $this->stream->close();
        $this->watch->closed();
    }
}
