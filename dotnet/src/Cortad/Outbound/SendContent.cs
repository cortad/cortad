using System.Net;

namespace Cortad;

/// <summary>
/// A model call's request body as the app built it, handed on untouched: it serializes through the
/// content it wraps, with the same headers and the same length, and shows each byte to the call as it
/// is written to the connection. Nothing is buffered or read ahead.
/// </summary>
internal sealed class SendContent : HttpContent
{
    readonly HttpContent _inner;
    volatile Call _call;
    volatile bool _whole;

    public SendContent(HttpContent inner, Call call)
    {
        _inner = inner;
        _call = call;
        // Its length, as the connection will ask for it, is settled before the headers are copied.
        _ = inner.Headers.ContentLength;
        foreach (var header in inner.Headers) Headers.TryAddWithoutValidation(header.Key, header.Value);
    }

    /// <summary>A request sent again (a retry of the same message) is a call of its own.</summary>
    public void Rebind(Call call)
    {
        _call = call;
        _whole = false;
    }

    protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
        SerializeToStreamAsync(stream, context, CancellationToken.None);

    protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context, CancellationToken cancellationToken)
    {
        await _inner.CopyToAsync(new WriteTap(stream, Keep(), Watching.Outbound), context, cancellationToken).ConfigureAwait(false);
        _whole = true;
    }

    protected override void SerializeToStream(Stream stream, TransportContext? context, CancellationToken cancellationToken)
    {
        _inner.CopyTo(new WriteTap(stream, Keep(), Watching.Outbound), context, cancellationToken);
        _whole = true;
    }

    protected override bool TryComputeLength(out long length)
    {
        var known = _inner.Headers.ContentLength;
        length = known ?? 0;
        return known.HasValue;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _inner.Dispose();
        base.Dispose(disposing);
    }

    // Only the first whole pass is kept; a pass that failed part way starts the call's copy again.
    ByteSink Keep()
    {
        var call = _call;
        if (_whole) return static _ => { };
        lock (call.Gate) call.Sent.Take();
        return call.KeepSent;
    }
}
