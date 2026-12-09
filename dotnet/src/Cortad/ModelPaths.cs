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
}
