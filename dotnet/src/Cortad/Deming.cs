namespace Cortad;

/// <summary>
/// Sends the turns of an app's AI to Cortad Deming: each request the app serves that calls a model,
/// every model call made while answering it, the other requests made on the way, and what the person
/// received. Nothing is kept or sent until CORTAD_API_KEY is set, and nothing the app sends or
/// receives is changed.
/// </summary>
/// <remarks>
/// Model calls are read back on Cortad's server, by the code the cortad npm package reads its own
/// with: the bytes that crossed the network leave the app masked, never parsed into an SDK's types.
/// </remarks>
public static class Deming
{
    /// <summary>This package's release.</summary>
    public const string Version = "1.1.0";

    /// <summary>
    /// Watches every HttpClient request in the process, and the requests an ASP.NET Core app serves.
    /// It runs once however often it is called; put it first in Program.cs, before any client or host
    /// is built.
    /// </summary>
    public static void Start()
    {
        try
        {
            Watching.Begin();
        }
        catch (Exception e)
        {
            Warnings.Once("start", $"Deming could not start ({e.GetType().Name}: {e.Message}); the app runs as it would without it.");
        }
    }

    /// <summary>
    /// Names the person the current turn answers, where the request does not carry them as Cortad
    /// reads it, and lays <paramref name="traits"/> (plain values such as plan, role or country) on
    /// that person's turns from here on. Call it from the request's own flow, after the app knows who
    /// signed in.
    /// </summary>
    public static void Identify(string userId, IEnumerable<KeyValuePair<string, object?>>? traits = null)
    {
        if (string.IsNullOrEmpty(userId)) return;
        try
        {
            userId = JsonBytes.Valid(userId);
            if (traits is not null) Traits.Keep(userId, traits);
            if (Ambient.Current is { } turn)
            {
                lock (turn.Gate) (turn.User, turn.UserSource) = (userId, "app");
            }
        }
        catch (Exception e)
        {
            Warnings.Once("identify", $"Deming could not note who this is ({e.GetType().Name}: {e.Message}).");
        }
    }

    /// <summary>Names the conversation the current turn belongs to, where the request does not.</summary>
    public static void Conversation(string id)
    {
        if (string.IsNullOrEmpty(id) || Ambient.Current is not { } turn) return;
        lock (turn.Gate) (turn.Conversation, turn.ConversationSource) = (JsonBytes.Valid(id), "app");
    }

    /// <summary>
    /// Masks these words (a patient's name, say) wherever they stand in the current turn, as
    /// [redacted:hidden]: each phrase and each word of it, in any case. They stay in this process and
    /// never leave it.
    /// </summary>
    public static void Hide(params string?[] phrases)
    {
        if (phrases is null || Ambient.Current is not { } turn) return;
        try
        {
            turn.Hide(phrases);
        }
        catch (Exception e)
        {
            Warnings.Once("hide", $"Deming could not note the words to hide ({e.GetType().Name}: {e.Message}).");
        }
    }

    /// <summary>
    /// Sends every finished turn now and returns when they have gone or the token is done. A server
    /// never needs it; a program that exits straight after its last turn awaits it first.
    /// </summary>
    public static Task FlushAsync(CancellationToken cancellationToken = default) =>
        Runtime.Wire?.FlushAsync(cancellationToken) ?? Task.CompletedTask;
}
