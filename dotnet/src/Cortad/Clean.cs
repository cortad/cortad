using System.Text.RegularExpressions;

namespace Cortad;

/// <summary>
/// How one turn's strings are masked: Pii's list, then with health on Health's, then the words the app
/// hid on the turn. A kept name's value loses emails and hidden words alone; with health on, everything
/// under a key Health.Keyed names goes whole, numbers and kept names too. With either, object keys go
/// through the same mask, each once.
/// </summary>
internal sealed class Clean(bool health, Regex? hidden)
{
    public static readonly Clean Plain = new(false, null);

    const int MostKeys = 10_000;

    Dictionary<string, string>? _keys;

    public static Clean For(bool health, IReadOnlyCollection<string>? words) =>
        new(health, words is { Count: > 0 } ? Health.Hidden(words) : null);

    public bool MasksKeys => health || hidden is not null;

    public string Scrub(string text)
    {
        var masked = Pii.Scrub(text);
        return Hide(health ? Health.Scrub(masked) : masked);
    }

    public string Kept(string text) => Hide(Pii.Emails(text));

    /// <summary>The label everything under this key goes as, with health on.</summary>
    public string? Label(string? key) => health ? Health.Keyed(key) : null;

    /// <summary>An object key, masked as words are. One turn is encoded on one thread, so the memo takes no lock.</summary>
    public string Key(string key)
    {
        _keys ??= new(StringComparer.Ordinal);
        if (_keys.TryGetValue(key, out var masked)) return masked;
        masked = Scrub(key);
        if (_keys.Count < MostKeys) _keys[key] = masked;
        return masked;
    }

    string Hide(string text)
    {
        if (hidden is null) return text;
        try
        {
            return hidden.Replace(text, "[redacted:hidden]");
        }
        catch (RegexMatchTimeoutException)
        {
            return "[redacted:unscanned]";
        }
    }
}
