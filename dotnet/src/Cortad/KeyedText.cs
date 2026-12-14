using System.Buffers;
using System.Text;
using System.Text.RegularExpressions;

namespace Cortad;

/// <summary>
/// JSON written out as text (a tool's arguments, say), as js/health.mjs's keyedText reads it: the value
/// under a key Health.Keyed names goes whole as "[redacted:&lt;label&gt;]", a string, a number, or an
/// object or a list with all it holds. A value cut short runs to the end of the text, and that goes too.
/// Empty strings, null, true and false stay.
/// </summary>
internal static class KeyedText
{
    static readonly Regex Key = new(@"""([A-Za-z][A-Za-z0-9_ -]{0,39})""[ \t\r\n]*:[ \t\r\n]*", RegexOptions.ECMAScript | RegexOptions.Compiled, TimeSpan.FromSeconds(2));

    static readonly HashSet<string> Left = new(StringComparer.Ordinal) { "", "\"\"", "null", "true", "false" };

    static readonly SearchValues<char> Ends = SearchValues.Create(",}] \t\r\n");

    public static string Mask(string text)
    {
        StringBuilder? output = null;
        var from = 0;
        var at = 0;
        while (Key.Match(text, at) is { Success: true } m)
        {
            at = m.Index + m.Length;
            if (Health.Keyed(m.Groups[1].Value) is not { } label) continue;
            var end = ValueEnd(text, at);
            if (Left.Contains(text[at..end])) continue;
            output ??= new StringBuilder(text.Length);
            output.Append(text, from, at - from).Append("\"[redacted:").Append(label).Append("]\"");
            from = at = end;
        }
        return output is null ? text : output.Append(text, from, text.Length - from).ToString();
    }

    /// <summary>Where the JSON value at text[at] ends, or the end of the text for one cut short.</summary>
    static int ValueEnd(string text, int at)
    {
        var open = at < text.Length ? text[at] : '\0';
        if (open == '"')
        {
            for (var i = at + 1; i < text.Length; i++)
            {
                if (text[i] == '\\') i++;
                else if (text[i] == '"') return i + 1;
            }
            return text.Length;
        }
        if (open is '{' or '[')
        {
            var depth = 0;
            for (var i = at; i < text.Length; i++)
            {
                var c = text[i];
                if (c == '"') i = ValueEnd(text, i) - 1;
                else if (c is '{' or '[') depth++;
                else if ((c is '}' or ']') && --depth == 0) return i + 1;
            }
            return text.Length;
        }
        var end = text.AsSpan(at).IndexOfAny(Ends);
        return end < 0 ? text.Length : at + end;
    }
}
