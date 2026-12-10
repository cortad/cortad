using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Cortad;

/// <summary>What an incoming request already carries, read when it ends.</summary>
internal sealed record RequestFacts
{
    /// <summary>The user the app's own authentication put on the request.</summary>
    public string? SignedIn { get; init; }
    /// <summary>The header CORTAD_USER_HEADER names, as the request carried it.</summary>
    public string? UserHeader { get; init; }
    public string? Cookie { get; init; }
    public string? VisitHeader { get; init; }
    public string? ContentLanguage { get; init; }
    /// <summary>Where the browser says the request came from; page script cannot set it.</summary>
    public string? SecFetchSite { get; init; }
    public string Path { get; init; } = "";
    public Func<string, string?> Query { get; init; } = _ => null;
    public ReadOnlyMemory<byte> Body { get; init; }
}

/// <summary>
/// Who is talking and in which conversation, as the npm package reads it (js/infer.mjs). The person is
/// the user the app's own authentication signed in, or the header its own gateway sets where
/// CORTAD_USER_HEADER names it: nothing else a client sends names anyone. The body was kept only for
/// the conversation and is never sent.
/// </summary>
internal static partial class Infer
{
    const int MostId = 200;

    internal static readonly string[] ConversationKeys =
        ["conversationId", "conversation_id", "sessionId", "session_id", "chatId", "chat_id", "threadId", "thread_id", "convoId", "convo_id"];

    [GeneratedRegex(@"/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|\z)", RegexOptions.CultureInvariant)]
    private static partial Regex InPath();

    [GeneratedRegex(@"\A[0-9a-f-]{8,64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex VisitId();

    [GeneratedRegex(@"(?:\A|,)[ \t]*x-cortad-([0-9a-f]{8})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{8})[ \t]*(?:,|\z)", RegexOptions.CultureInvariant)]
    private static partial Regex VisitLanguage();

    [GeneratedRegex(@"(?:^|;\s*)cortad_visit=([^;.]*)", RegexOptions.CultureInvariant)]
    private static partial Regex VisitCookie();

    public static void Read(Turn turn, RequestFacts request)
    {
        using var document = ParseBody(request.Body);
        var body = document?.RootElement.ValueKind == JsonValueKind.Object ? document.RootElement : default;
        lock (turn.Gate)
        {
            if (turn.User.Length == 0) (turn.User, turn.UserSource) = Person(request);
            if (turn.Conversation.Length == 0) (turn.Conversation, turn.ConversationSource) = Conversation(request, body);
            if (Visit(request) is { } visit) turn.Visit = visit;
        }
    }

    // The page tag's visit: its header on the page's own server; on the app's other hosts a
    // Content-Language entry x-cortad- and its 32 hex digits in four groups of 8, a valid BCP 47 tag
    // CORS lets through unasked; or its cookie, up to the first dot, where the app sends credentials. Any
    // site's page can send that Content-Language unasked too, so it counts only on a request the browser
    // marks as from the app's own site, which page script cannot fake.
    static string? Visit(RequestFacts request)
    {
        if (request.VisitHeader is { } header && VisitId().IsMatch(header)) return header;
        var language = request.SecFetchSite is "same-origin" or "same-site"
            ? VisitLanguage().Match(request.ContentLanguage ?? "")
            : Match.Empty;
        if (language.Success)
        {
            var g = language.Groups;
            return $"{g[1].Value}-{g[2].Value}-{g[3].Value}-{g[4].Value}-{g[5].Value}{g[6].Value}";
        }
        var cookie = VisitCookie().Match(request.Cookie ?? "");
        return cookie.Success && VisitId().IsMatch(cookie.Groups[1].Value) ? cookie.Groups[1].Value : null;
    }

    internal static (string, string) Person(RequestFacts request)
    {
        if (IdOk(request.SignedIn)) return (request.SignedIn!, "request");
        return IdOk(request.UserHeader) ? (request.UserHeader!, "header") : ("", "");
    }

    internal static (string, string) Conversation(RequestFacts request, JsonElement body)
    {
        foreach (var key in ConversationKeys)
        {
            var id = FirstId(Property(body, key));
            if (id.Length > 0) return (id, "request");
        }
        if (Property(body, "messages")?.ValueKind == JsonValueKind.Array)
        {
            var id = FirstId(Property(body, "id"));
            if (id.Length > 0) return (id, "request");
        }
        foreach (var key in ConversationKeys)
        {
            if (request.Query(key) is { } id && IdOk(id)) return (id, "request");
        }
        var inPath = InPath().Match(request.Path);
        return inPath.Success ? (inPath.Groups[1].Value, "request") : ("", "");
    }

    static JsonDocument? ParseBody(ReadOnlyMemory<byte> body)
    {
        if (body.IsEmpty) return null;
        try { return JsonDocument.Parse(JsonBytes.Repair(body.Span) ?? body); }
        catch (JsonException) { return null; }
    }

    static JsonElement? Property(JsonElement from, string name) =>
        from.ValueKind == JsonValueKind.Object && from.TryGetProperty(name, out var value) ? value : null;

    static string FirstId(params JsonElement?[] values)
    {
        foreach (var value in values)
        {
            switch (value?.ValueKind)
            {
                case JsonValueKind.String when IdOk(value.Value.GetString()):
                    return value.Value.GetString()!;
                case JsonValueKind.Number when IdOk(value.Value.GetRawText()):
                    return value.Value.GetRawText();
            }
        }
        return "";
    }

    static bool IdOk(string? id) => !string.IsNullOrEmpty(id) && Encoding.UTF8.GetByteCount(id) <= MostId;
}
