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

    /// <summary>
    /// The header the app's own gateway sets to the person it signed in, where the app names one in
    /// CORTAD_USER_HEADER. A client can send any header, so none is read unless the app says so.
    /// </summary>
    public static string? UserHeader()
    {
        var name = Environment.GetEnvironmentVariable("CORTAD_USER_HEADER")?.Trim();
        if (string.IsNullOrEmpty(name)) return null;
        if (name.Length <= 64 && name.All(c => char.IsAsciiLetterOrDigit(c) || c == '-')) return name;
        Warnings.Once("user header", "CORTAD_USER_HEADER is not a header name, so no person is read from requests.");
        return null;
    }

    /// <summary>
    /// CORTAD_MASK=health masks a health conversation's identifiers too (Health). Any other value turns
    /// it on as well, with a warning: a misspelled opt-in must not send what it meant to mask.
    /// </summary>
    public static bool Health()
    {
        var value = Environment.GetEnvironmentVariable("CORTAD_MASK")?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(value)) return false;
        if (value != "health") Warnings.Once("mask", "CORTAD_MASK is set but is not \"health\", so health masking is on anyway. Set it to health to silence this, or unset it to turn masking off.");
        return true;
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
