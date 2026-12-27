using System.IO.Pipelines;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace Cortad;

/// <summary>
/// The response body feature the server gave this request, with what the app writes shown to the
/// turn once its first model call began. Every member goes straight through to the original, so
/// streaming, flushing, SendFile and StartAsync behave as they do without it.
/// </summary>
internal sealed class TurnBody(IHttpResponseBodyFeature inner, Turn turn, IHeaderDictionary headers) : IHttpResponseBodyFeature
{
    Stream? _stream;
    PipeWriter? _writer;

    public Stream Stream => _stream ??= new WriteTap(inner.Stream, Keep, Watching.Inbound);

    public PipeWriter Writer => _writer ??= new WriterTap(inner.Writer, Keep);

    public void DisableBuffering() => inner.DisableBuffering();

    public Task StartAsync(CancellationToken cancellationToken = default) => inner.StartAsync(cancellationToken);

    public Task SendFileAsync(string path, long offset, long? count, CancellationToken cancellationToken = default) =>
        inner.SendFileAsync(path, offset, count, cancellationToken);

    public Task CompleteAsync() => inner.CompleteAsync();

    // Text, JSON and event streams, as they were written: a compressed body is not read.
    void Keep(ReadOnlySpan<byte> bytes)
    {
        if (!turn.Answering) return;
        string type = headers.ContentType.ToString();
        if (!IsWords(type) || (headers.ContentEncoding.Count > 0 && headers.ContentEncoding != "identity")) return;
        turn.Deliver(bytes, type);
    }

    // A body with no type declared is kept: the person's browser reads it as text.
    static bool IsWords(string type) =>
        type.Length == 0
        || type.StartsWith("text/", StringComparison.OrdinalIgnoreCase)
        || type.Contains("json", StringComparison.OrdinalIgnoreCase)
        || type.Contains("event-stream", StringComparison.OrdinalIgnoreCase);
}

/// <summary>A pipe writer that passes everything to the one it wraps and shows each byte written to a sink.</summary>
internal sealed class WriterTap(PipeWriter inner, ByteSink sink) : PipeWriter
{
    Memory<byte> _last;

    public override bool CanGetUnflushedBytes => inner.CanGetUnflushedBytes;

    public override long UnflushedBytes => inner.UnflushedBytes;

    public override Memory<byte> GetMemory(int sizeHint = 0) => _last = inner.GetMemory(sizeHint);

    public override Span<byte> GetSpan(int sizeHint = 0) => (_last = inner.GetMemory(sizeHint)).Span;

    public override void Advance(int bytes)
    {
        if (bytes > 0 && bytes <= _last.Length) Show(_last.Span[..bytes]);
        inner.Advance(bytes);
    }

    public override ValueTask<FlushResult> WriteAsync(ReadOnlyMemory<byte> source, CancellationToken cancellationToken = default)
    {
        Show(source.Span);
        return inner.WriteAsync(source, cancellationToken);
    }

    public override ValueTask<FlushResult> FlushAsync(CancellationToken cancellationToken = default) => inner.FlushAsync(cancellationToken);

    public override void CancelPendingFlush() => inner.CancelPendingFlush();

    public override void Complete(Exception? exception = null) => inner.Complete(exception);

    public override ValueTask CompleteAsync(Exception? exception = null) => inner.CompleteAsync(exception);

    void Show(ReadOnlySpan<byte> bytes)
    {
        try { sink(bytes); }
        catch (Exception e) { Warnings.Fault(Watching.Inbound, e); }
    }
}
