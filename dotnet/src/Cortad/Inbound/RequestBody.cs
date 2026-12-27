namespace Cortad;

/// <summary>What the app reads of the incoming request, kept for the ids it carries and never sent.</summary>
internal sealed class RequestBody(Turn turn) : IReadWatch
{
    public void Got(ReadOnlySpan<byte> bytes, Exception? error, bool end)
    {
        if (bytes.IsEmpty) return;
        lock (turn.Gate) turn.Body.Add(bytes, Turn.MostBody);
    }

    public void Closed()
    {
    }
}
