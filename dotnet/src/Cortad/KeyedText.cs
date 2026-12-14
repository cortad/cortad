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

    static readonly SearchValues<char> Marks = SearchValues.Create("\"{}");

    static readonly SearchValues<char> Blanks = SearchValues.Create(" \t\r\n");

    public static string Mask(string text)
    {
        StringBuilder? output = null;
        HashSet<int>? tools = null;
        var from = 0;
        var at = 0;
        while (Key.Match(text, at) is { Success: true } m)
        {
            at = m.Index + m.Length;
            var key = m.Groups[1].Value;
            if (Health.Keyed(key) is not { } label) continue;
            if (label == "name" && Health.Bare(key) && (tools ??= ToolNames(text)).Contains(m.Index)) continue;
            var end = ValueEnd(text, at);
            if (Left.Contains(text[at..end])) continue;
            output ??= new StringBuilder(text.Length);
            output.Append(text, from, at - from).Append("\"[redacted:").Append(label).Append("]\"");
            from = at = end;
        }
        return output is null ? text : output.Append(text, from, text.Length - from).ToString();
    }

    /// <summary>
    /// Where the text names a tool, as js/health.mjs's toolNames: the position of each bare "name" key
    /// whose object holds one of Health.ToolKeys with an object after it (or a string after "arguments"),
    /// or a type in Health.ToolTypes. Braces are counted outside strings, an object left open is decided at
    /// the end, and a name this reading misses is a person's.
    /// </summary>
    static HashSet<int> ToolNames(string text)
    {
        var found = new HashSet<int>();
        var open = new List<Frame> { new() };
        var i = 0;
        while (text.AsSpan(i).IndexOfAny(Marks) is >= 0 and var next)
        {
            i += next;
            switch (text[i])
            {
                case '{':
                    open.Add(new Frame());
                    i++;
                    break;
                case '}':
                    if (open.Count > 1)
                    {
                        open[^1].Decide(found);
                        open.RemoveAt(open.Count - 1);
                    }
                    i++;
                    break;
                default:
                    var end = ValueEnd(text, i);
                    var colon = After(text, end);
                    if (colon < text.Length && text[colon] == ':')
                    {
                        var key = text[(i + 1)..(end - 1)];
                        var frame = open[^1];
                        if (Health.Bare(key)) frame.Names.Add(i);
                        else if (Health.ToolKeys.Contains(key)) frame.Tool |= Health.ToolStart(key, text, After(text, colon + 1));
                        else if (key == "type") frame.Tool |= StringAt(text, After(text, colon + 1)) is { } type && Health.ToolTypes.Contains(type);
                    }
                    i = end;
                    break;
            }
        }
        foreach (var frame in open) frame.Decide(found);
        return found;
    }

    sealed class Frame
    {
        public readonly List<int> Names = [];
        public bool Tool;

        public void Decide(HashSet<int> found)
        {
            if (Tool) found.UnionWith(Names);
        }
    }

    static int After(string text, int at)
    {
        var next = at < text.Length ? text.AsSpan(at).IndexOfAnyExcept(Blanks) : -1;
        return next < 0 ? text.Length : at + next;
    }

    static string? StringAt(string text, int at)
    {
        if (at >= text.Length || text[at] != '"') return null;
        var end = ValueEnd(text, at);
        return end - 1 > at ? text[(at + 1)..(end - 1)] : "";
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
