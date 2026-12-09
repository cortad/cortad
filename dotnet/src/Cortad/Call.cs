namespace Cortad;

internal sealed record Problem(string Name, string Message, int Status = 0);

internal readonly record struct Step(string Method, string Host, string Path, int Status, long Start, long End);

/// <summary>A model call as it crossed the network.</summary>
internal sealed class Call(string host, string path)
{
    /// <summary>A model call's request, or its response, is kept up to here.</summary>
    public const int MostBytes = 4 << 20;

    public readonly object Gate = new();
    public readonly string Host = host;
    public readonly string Path = path;
    public readonly long Start = Clock.Now();
    public long First;
    public long End;
    public int Status;
    public string Type = "";
    public string Encoding = "";
    public readonly ByteBuffer Sent = new();
    public readonly ByteBuffer Got = new();
    public Problem? Failure;
    public bool Done;
    public bool Taken;

    public void KeepSent(ReadOnlySpan<byte> bytes)
    {
        lock (Gate)
        {
            if (!Taken) Sent.Add(bytes, MostBytes);
        }
    }
}
