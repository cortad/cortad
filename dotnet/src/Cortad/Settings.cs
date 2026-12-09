namespace Cortad;

/// <summary>What the environment says about where turns go and whether they go at all.</summary>
internal static class Settings
{
    public const string KeyPrefix = "ct_ing_";

    static readonly string[] ReleaseVars =
    [
        "VERCEL_GIT_COMMIT_SHA", "CF_PAGES_COMMIT_SHA", "RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA",
        "SOURCE_VERSION", "GITHUB_SHA", "K_REVISION",
    ];

    public static string Key => Environment.GetEnvironmentVariable("CORTAD_API_KEY") ?? "";

    public static bool Disabled => Truthy(Environment.GetEnvironmentVariable("CORTAD_DISABLED"));

    // Visible ASCII only: the first characters go out in a header, which refuses a line break.
    public static bool IsCortadKey(string key) =>
        key.StartsWith(KeyPrefix, StringComparison.Ordinal) && key.Length >= KeyPrefix.Length + 8 && key.All(c => c is > ' ' and < '\u007f');

    /// <summary>
    /// Cortad, or this machine for a review copy. Anything else is refused, so an environment
    /// variable can never send a conversation somewhere else.
    /// </summary>
    public static string? ApiOf(string? raw)
    {
        if (string.IsNullOrEmpty(raw)) raw = "https://cortad.com";
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var url) || url.Host.Length == 0) return null;
        var host = url.Host.Trim('[', ']');
        var ours = url.Scheme == Uri.UriSchemeHttps && (host == "cortad.com" || host.EndsWith(".cortad.com", StringComparison.Ordinal));
        var local = host is "localhost" or "127.0.0.1" or "::1" && (url.Scheme == Uri.UriSchemeHttp || url.Scheme == Uri.UriSchemeHttps);
        return ours || local ? $"{url.Scheme}://{url.Authority}/api" : null;
    }

    public static string Release()
    {
        foreach (var name in ReleaseVars)
        {
            var value = Environment.GetEnvironmentVariable(name);
            if (!string.IsNullOrEmpty(value)) return value;
        }
        return "";
    }

    static bool Truthy(string? value) => value?.ToLowerInvariant() is "1" or "true" or "yes";
}
