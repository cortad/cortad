using System.Globalization;

namespace Cortad;

/// <summary>
/// What Identify said of each person, laid on their later turns as plain values, unmasked: the app
/// chose them to say who the person is.
/// </summary>
internal static class Traits
{
    // At least the MostPeople people identified last, in two generations, as the npm package keeps them:
    // a person identified joins the young one, and when it fills the old one is dropped whole.
    const int MostPeople = 10_000;
    const int MostTraits = 32;
    const int MostText = 256;

    static readonly object Gate = new();
    static Dictionary<string, IReadOnlyDictionary<string, object?>> _young = [];
    static Dictionary<string, IReadOnlyDictionary<string, object?>> _old = [];

    public static void Keep(string user, IEnumerable<KeyValuePair<string, object?>> traits)
    {
        var plain = new Dictionary<string, object?>();
        foreach (var (name, value) in traits.Take(MostTraits)) plain[Text(name)] = Plain(value);
        if (plain.Count == 0) return;
        lock (Gate)
        {
            // Each call's traits over the ones before, still no more than MostTraits.
            foreach (var (name, value) in Held(user) ?? new Dictionary<string, object?>())
            {
                if (!plain.ContainsKey(name) && plain.Count < MostTraits) plain[name] = value;
            }
            _young[user] = plain;
            if (_young.Count >= MostPeople) (_old, _young) = (_young, []);
        }
    }

    public static IReadOnlyDictionary<string, object?>? For(string user)
    {
        lock (Gate) return Held(user);
    }

    static IReadOnlyDictionary<string, object?>? Held(string user) => _young.GetValueOrDefault(user) ?? _old.GetValueOrDefault(user);

    public static void Reset()
    {
        lock (Gate)
        {
            _young = [];
            _old = [];
        }
    }

    static object? Plain(object? value) => value switch
    {
        string s => Text(s),
        null or bool or sbyte or byte or short or ushort or int or uint or long or ulong or decimal => value,
        float f when float.IsFinite(f) => f,
        double d when double.IsFinite(d) => d,
        DateTime at => at.ToString("O", CultureInfo.InvariantCulture),
        DateTimeOffset at => at.ToString("O", CultureInfo.InvariantCulture),
        IFormattable formatted => formatted.ToString(null, CultureInfo.InvariantCulture),
        _ => Text(value.ToString() ?? ""),
    };

    static string Text(string text)
    {
        if (text.Length > MostText) text = text[..(char.IsHighSurrogate(text[MostText - 1]) ? MostText - 1 : MostText)];
        return JsonBytes.Valid(text);
    }
}
