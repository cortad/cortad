namespace Cortad;

/// <summary>Told what a stream's reader got, and when the reader is done with it.</summary>
internal interface IReadWatch
{
    void Got(ReadOnlySpan<byte> bytes, Exception? error, bool end);

    void Closed();
}

/// <summary>
/// A response body as the app reads it: every read goes through to the stream it wraps, and what it
/// returns is shown to the watch afterwards, so a stream reaches the app chunk by chunk as before.
/// </summary>
internal sealed class ReadTap(Stream inner, IReadWatch watch) : Stream
{
    public override bool CanRead => inner.CanRead;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }

    public override int Read(Span<byte> buffer)
    {
        int n;
        try { n = inner.Read(buffer); }
        catch (Exception e)
        {
            watch.Got([], e, false);
            throw;
        }
        watch.Got(buffer[..n], null, n == 0 && !buffer.IsEmpty);
        return n;
    }

    public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        int n;
        try { n = await inner.ReadAsync(buffer, cancellationToken).ConfigureAwait(false); }
        catch (Exception e)
        {
            watch.Got([], e, false);
            throw;
        }
        watch.Got(buffer.Span[..n], null, n == 0 && !buffer.IsEmpty);
        return n;
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    public override void Flush()
    {
    }

    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

    public override void SetLength(long value) => throw new NotSupportedException();

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            inner.Dispose();
            watch.Closed();
        }
        base.Dispose(disposing);
    }

    public override async ValueTask DisposeAsync()
    {
        await inner.DisposeAsync().ConfigureAwait(false);
        watch.Closed();
        await base.DisposeAsync().ConfigureAwait(false);
    }
}
