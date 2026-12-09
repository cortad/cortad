using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Cortad;

/// <summary>What an incoming request already carries, read when it ends.</summary>
internal sealed record RequestFacts
{
    public string? UserHeader { get; init; }
    public string? Authorization { get; init; }
    public string? Cookie { get; init; }
    public string? VisitHeader { get; init; }
    public string Path { get; init; } = "";
    public Func<string, string?> Query { get; init; } = _ => null;
    public ReadOnlyMemory<byte> Body { get; init; }
}

/// <summary>
/// Who is talking and in which conversation, as the npm package reads it (js/infer.mjs). The body was
/// kept only for this and is never sent.
/// </summary>
internal static partial class Infer
{
    const int MostId = 200;

    internal static readonly string[] ConversationKeys =
        ["conversationId", "conversation_id", "sessionId", "session_id", "chatId", "chat_id", "threadId", "thread_id", "convoId", "convo_id"];

    [GeneratedRegex(@"/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|\z)", RegexOptions.CultureInvariant)]
    private static partial Regex InPath();

    [GeneratedRegex(@"(?:^|;\s*)(__session|__Secure-authjs\.session-token|authjs\.session-token|__Secure-next-auth\.session-token|next-auth\.session-token|sb-access-token|connect\.sid|sessionid|session|sid)=([^;]{8,})", RegexOptions.CultureInvariant)]
    private static partial Regex SessionCookie();

    [GeneratedRegex(@"\A[0-9a-f-]{8,64}\z", RegexOptions.CultureInvariant)]
    private static partial Regex VisitId();

    [GeneratedRegex(@"(?:^|;\s*)cortad_visit=([^;]*)", RegexOptions.CultureInvariant)]
    private static partial Regex VisitCookie();

    public static void Read(Turn turn, RequestFacts request)
    {
        using var document = ParseBody(request.Body);
        var body = document?.RootElement.ValueKind == JsonValueKind.Object ? document.RootElement : default;
        lock (turn.Gate)
        {
            if (turn.User.Length == 0) (turn.User, turn.UserSource) = Person(request, body);
            if (turn.Conversation.Length == 0) (turn.Conversation, turn.ConversationSource) = Conversation(request, body);
            if (Visit(request) is { } visit) turn.Visit = visit;
        }
    }

    // The header, or the page tag's cookie when the header is missing or is not a visit.
    static string? Visit(RequestFacts request)
    {
        if (request.VisitHeader is { } header && VisitId().IsMatch(header)) return header;
        var cookie = VisitCookie().Match(request.Cookie ?? "");
        return cookie.Success && VisitId().IsMatch(cookie.Groups[1].Value) ? cookie.Groups[1].Value : null;
    }

    internal static (string, string) Person(RequestFacts request, JsonElement body)
    {
        if (IdOk(request.UserHeader)) return (request.UserHeader!, "header");
        var fromBody = FirstId(Property(body, "userId"), Property(body, "user_id"), StringOnly(Property(body, "user")));
        if (fromBody.Length > 0) return (fromBody, "body");
        var subject = TokenSubject(request.Authorization);
        if (subject.Length > 0) return (subject, "token");
        var cookie = request.Cookie is { Length: > 0 } header ? SessionCookie().Match(header) : null;
        if (cookie is not { Success: true } || cookie.Groups[2].Value.Length > 4096) return ("", "");
        var value = cookie.Groups[2].Value;
        try { value = Uri.UnescapeDataString(value); } catch (UriFormatException) { }
        subject = TokenSubject("Bearer " + value);
        return subject.Length > 0 ? (subject, "token") : (cookie.Groups[1].Value + ":" + value, "session");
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

    /// <summary>The subject of a bearer JSON Web Token, read without verifying it: it names a person for grouping only.</summary>
    static string TokenSubject(string? header)
    {
        if (header is not { Length: >= 8 and <= 8192 } || !header.StartsWith("bearer ", StringComparison.OrdinalIgnoreCase)) return "";
        var parts = header[7..].Trim().Split('.');
        if (parts.Length != 3) return "";
        try
        {
            var payload = parts[1].TrimEnd('=').Replace('-', '+').Replace('_', '/');
            payload = payload.PadRight(payload.Length + (4 - payload.Length % 4) % 4, '=');
            var decoded = Convert.FromBase64String(payload);
            using var claims = JsonDocument.Parse(JsonBytes.Repair(decoded) ?? decoded);
            var root = claims.RootElement;
            return root.ValueKind == JsonValueKind.Object
                ? FirstId(Property(root, "sub"), Property(root, "user_id"), Property(root, "uid"), Property(root, "id"))
                : "";
        }
        catch (Exception e) when (e is FormatException or JsonException)
        {
            return "";
        }
    }

    static JsonDocument? ParseBody(ReadOnlyMemory<byte> body)
    {
        if (body.IsEmpty) return null;
        try { return JsonDocument.Parse(JsonBytes.Repair(body.Span) ?? body); }
        catch (JsonException) { return null; }
    }

    static JsonElement? Property(JsonElement from, string name) =>
        from.ValueKind == JsonValueKind.Object && from.TryGetProperty(name, out var value) ? value : null;

    static JsonElement? StringOnly(JsonElement? value) => value?.ValueKind == JsonValueKind.String ? value : null;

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
