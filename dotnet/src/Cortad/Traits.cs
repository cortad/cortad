using System.Globalization;

namespace Cortad;

/// <summary>What Identify said of each person, laid on their later turns as plain values.</summary>
internal static class Traits
{
    // The people identified last are kept, up to MostPeople; a newer person pushes out the oldest.
    const int MostPeople = 10_000;
    const int MostTraits = 32;
    const int MostText = 256;

    static readonly object Gate = new();
    static Dictionary<string, IReadOnlyDictionary<string, object?>> _people = [];
    static Queue<string> _order = [];

    public static void Keep(string user, IEnumerable<KeyValuePair<string, object?>> traits)
    {
        var plain = new Dictionary<string, object?>();
        foreach (var (name, value) in traits.Take(MostTraits)) plain[Text(name)] = Plain(value);
        if (plain.Count == 0) return;
        lock (Gate)
        {
            if (!_people.ContainsKey(user))
            {
                if (_people.Count >= MostPeople) _people.Remove(_order.Dequeue());
                _order.Enqueue(user);
            }
            _people[user] = plain;
        }
    }

    public static IReadOnlyDictionary<string, object?>? For(string user)
    {
        lock (Gate) return _people.GetValueOrDefault(user);
    }

    public static void Reset()
    {
        lock (Gate)
        {
            _people = [];
            _order = [];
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
