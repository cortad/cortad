using System.Net;

namespace Cortad;

/// <summary>
/// A model call's response as the app receives it: the app gets this in the place of the content the
/// handler produced, with every header copied, and each byte it reads, to a buffer or a stream, comes
/// from the original as the app asks for it and is shown to the call on its way. A stream of events
/// therefore reaches the app chunk by chunk, as it would without Cortad.
/// </summary>
internal sealed class ReceiveContent : HttpContent
{
    readonly HttpContent _inner;
    readonly Watch _watch;

    public ReceiveContent(HttpContent inner, Watch watch)
    {
        _inner = inner;
        _watch = watch;
        foreach (var header in inner.Headers) Headers.TryAddWithoutValidation(header.Key, header.Value);
    }

    protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
        SerializeToStreamAsync(stream, context, CancellationToken.None);

    protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context, CancellationToken cancellationToken)
    {
        try { await _inner.CopyToAsync(new WriteTap(stream, bytes => _watch.Got(bytes, null, false), Watching.Outbound), context, cancellationToken).ConfigureAwait(false); }
        catch (Exception e)
        {
            _watch.Got([], e, false);
            throw;
        }
        _watch.Got([], null, true);
    }

    protected override void SerializeToStream(Stream stream, TransportContext? context, CancellationToken cancellationToken)
    {
        try { _inner.CopyTo(new WriteTap(stream, bytes => _watch.Got(bytes, null, false), Watching.Outbound), context, cancellationToken); }
        catch (Exception e)
        {
            _watch.Got([], e, false);
            throw;
        }
        _watch.Got([], null, true);
    }

    protected override Stream CreateContentReadStream(CancellationToken cancellationToken) =>
        new ReadTap(_inner.ReadAsStream(cancellationToken), _watch);

    protected override async Task<Stream> CreateContentReadStreamAsync(CancellationToken cancellationToken) =>
        new ReadTap(await _inner.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), _watch);

    protected override bool TryComputeLength(out long length)
    {
        var known = _inner.Headers.ContentLength;
        length = known ?? 0;
        return known.HasValue;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _inner.Dispose();
            _watch.Closed();
        }
        base.Dispose(disposing);
    }
}
