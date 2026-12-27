namespace Cortad.Tests;

/// <summary>Turns built by hand, as the observers would leave them, for tests of what happens after.</summary>
static class Turns
{
    /// <summary>A turn with one finished model call, handed to the wire as it closes.</summary>
    public static Turn Send(string host = "api.openai.com", string path = "/v1/chat/completions", int gotBytes = 0, string? type = "text/plain")
    {
        var turn = new Turn();
        var call = new Call(host, path) { Status = 200, Type = type!, Done = true, End = Clock.Now() };
        call.KeepSent("""{"messages":[{"role":"user","content":"Is my claim open?"}]}"""u8);
        if (gotBytes > 0) call.Got.Add(Filler(gotBytes), Call.MostBytes);
        turn.Begin(call);
        turn.CallEnded();
        turn.Close();
        return turn;
    }

    public static byte[] Filler(int length)
    {
        var words = "the claim is open "u8;
        var bytes = new byte[length];
        for (var i = 0; i < length; i++) bytes[i] = words[i % words.Length];
        return bytes;
    }
}
