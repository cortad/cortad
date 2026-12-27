namespace Cortad;

/// <summary>
/// One outbound request the app made while a turn was open, or a model call: what it sent, what came
/// back, and how it ended. A request that is not a model call is kept as a step, with no body, header
/// or query.
/// </summary>
internal sealed class Watch(Turn turn, Call? call, string method, string host, string path) : IReadWatch
{
    static readonly byte[][] Ends =
    [
        "[DONE]"u8.ToArray(), "message_stop"u8.ToArray(), "response.completed"u8.ToArray(), "response.incomplete"u8.ToArray(),
        "response.failed"u8.ToArray(), "\"finishReason\""u8.ToArray(), "\"finish_reason\":\""u8.ToArray(), "\"done\":true"u8.ToArray(),
        "stream-end"u8.ToArray(), "message-end"u8.ToArray(),
    ];

    readonly long _start = Clock.Now();

    public Exception? Fault { get; set; }

    /// <summary>The response headers arrived, or the request failed first.</summary>
    public void Answered(HttpResponseMessage? response, TaskStatus status)
    {
        if (call is null)
        {
            turn.AddStep(new Step(method, host, path, response is null ? 0 : (int)response.StatusCode, _start, Clock.Now()));
            return;
        }
        if (response is null)
        {
            var canceled = status == TaskStatus.Canceled;
            lock (call.Gate)
            {
                call.Failure = new Problem(canceled ? "AbortError" : "Error", Fault?.Message ?? (canceled ? "the request was canceled" : "no response"));
            }
            Finish();
            return;
        }
        var content = response.Content;
        lock (call.Gate)
        {
            call.Status = (int)response.StatusCode;
            call.Type = content.Headers.ContentType?.ToString() ?? "";
            call.Encoding = string.Join(',', content.Headers.ContentEncoding);
        }
        if (content.Headers.ContentLength == 0 || response.StatusCode is System.Net.HttpStatusCode.NoContent or System.Net.HttpStatusCode.NotModified)
        {
            Finish();
            return;
        }
        response.Content = new ReceiveContent(content, this);
    }

    /// <summary>Bytes the app read, or the end of them, or the error that ended the read.</summary>
    public void Got(ReadOnlySpan<byte> bytes, Exception? error, bool end)
    {
        var c = call!;
        try
        {
            lock (c.Gate)
            {
                if (!bytes.IsEmpty)
                {
                    if (c.First == 0) c.First = Clock.Now();
                    turn.Touch();
                    if (!c.Taken) c.Got.Add(bytes, Call.MostBytes);
                }
                if (error is not null) c.Failure = new Problem("AbortError", error.Message);
            }
            if (error is not null || end) Finish();
        }
        catch (Exception e)
        {
            Warnings.Fault(Watching.Outbound, e);
        }
    }

    /// <summary>
    /// The app closing the body. An SDK stops reading at its stream's last event and a JSON decoder at
    /// the value's end, so a body closed before its end was cut short only when what came holds no end
    /// of its own.
    /// </summary>
    public void Closed()
    {
        var c = call!;
        try
        {
            lock (c.Gate)
            {
                if (!c.Done && c.Failure is null && c.Status < 400 && !Complete(c))
                {
                    c.Failure = new Problem("AbortError", "the response was closed before its end");
                }
            }
            Finish();
        }
        catch (Exception e)
        {
            Warnings.Fault(Watching.Outbound, e);
        }
    }

    void Finish()
    {
        var c = call!;
        lock (c.Gate)
        {
            if (c.Done) return;
            c.Done = true;
            c.End = Clock.Now();
        }
        turn.CallEnded();
    }

    static bool Complete(Call c)
    {
        var got = c.Got.Peek();
        if (c.Type.Contains("json", StringComparison.Ordinal) && !c.Type.Contains("ndjson", StringComparison.Ordinal) && Json.IsWhole(got)) return true;
        var tail = got[Math.Max(0, got.Length - 2048)..];
        foreach (var end in Ends)
        {
            if (tail.IndexOf(end) >= 0) return true;
        }
        return false;
    }
}
