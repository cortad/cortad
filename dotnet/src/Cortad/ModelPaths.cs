using System.Text.Json;
using System.Text.RegularExpressions;

namespace Cortad;

/// <summary>
/// Which outbound requests are model calls: a POST whose path ends as a model API's does, decided as
/// the npm package decides (js/capture/match.mjs), so a compatible, proxied or self-hosted endpoint is
/// seen without a list. test/fixtures/paths.json holds the cases every runtime is tested on.
/// </summary>
internal static partial class ModelPaths
{
    static readonly string[] Endings =
    [
        "/completions", "/responses", "/messages", ":generateContent", ":streamGenerateContent",
        ":rawPredict", ":streamRawPredict", "/api/chat", "/api/generate", "/v2/chat", "/v1/chat",
        "/generate", "/generate_stream",
    ];

    [GeneratedRegex(@"/model/[^/]+/(?:converse|converse-stream|invoke|invoke-with-response-stream)\z", RegexOptions.CultureInvariant)]
    private static partial Regex Bedrock();

    [GeneratedRegex(@"(?:^|\.)api-inference\.huggingface\.co$", RegexOptions.CultureInvariant)]
    private static partial Regex HuggingFace();

    public static bool IsModel(string path, string host)
    {
        foreach (var ending in Endings)
        {
            if (path.EndsWith(ending, StringComparison.Ordinal)) return true;
        }
        if (path.Contains("/model/", StringComparison.Ordinal) && Bedrock().IsMatch(path)) return true;
        if (!path.StartsWith("/models/", StringComparison.Ordinal)) return false;
        var colon = host.LastIndexOf(':');
        if (colon >= 0 && !host.AsSpan(colon).Contains(']')) host = host[..colon];
        return HuggingFace().IsMatch(host);
    }

    /// <summary>
    /// A request body a model API reads, as Cortad's reader decides (js/capture/read.mjs): a JSON object
    /// with what a provider is asked, and on a path ending /messages, Anthropic's messages and max_tokens,
    /// which no chat or mail API's message has. test/fixtures/bodies.json holds the cases.
    /// </summary>
    static readonly string[] Asked = ["messages", "max_tokens", "contents", "input", "prompt", "inputs", "inputText", "message"];

    public static bool IsModelBody(string path, ReadOnlySpan<byte> body)
    {
        // Only the top level is read: what lies deeper is skipped without a limit on its depth.
        var kinds = new Dictionary<string, JsonTokenType>(StringComparer.Ordinal);
        try
        {
            var reader = new Utf8JsonReader(body, new JsonReaderOptions { MaxDepth = int.MaxValue });
            if (!reader.Read() || reader.TokenType != JsonTokenType.StartObject) return false;
            while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
            {
                string? name = null;
                if (!reader.ValueIsEscaped) foreach (var key in Asked) if (name is null && reader.ValueTextEquals(key)) name = key;
                reader.Read();
                if (name is not null) kinds[name] = reader.TokenType;
                reader.Skip();
            }
            if (reader.Read()) return false;
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException)
        {
            return false;
        }
        bool Is(string key, params JsonTokenType[] tokens) => kinds.TryGetValue(key, out var kind) && tokens.Contains(kind);
        if (path.EndsWith("/messages", StringComparison.Ordinal)) return Is("messages", JsonTokenType.StartArray) && Is("max_tokens", JsonTokenType.Number);
        return Is("messages", JsonTokenType.StartArray) || Is("contents", JsonTokenType.StartArray)
            || Is("input", JsonTokenType.String, JsonTokenType.StartArray) || Is("prompt", JsonTokenType.String, JsonTokenType.StartArray)
            || Is("inputs", JsonTokenType.String) || Is("inputText", JsonTokenType.String) || Is("message", JsonTokenType.String);
    }
}
