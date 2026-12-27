using System.Text;
using System.Text.Unicode;

namespace Cortad;

/// <summary>
/// JSON from the internet may hold bytes System.Text.Json refuses to read as a string: invalid UTF-8,
/// or an escape for half of a surrogate pair (\ud83d alone). Go and JavaScript read both as U+FFFD, so
/// the bytes are repaired to say so before anything asks for a string.
/// </summary>
internal static class JsonBytes
{
    static ReadOnlySpan<byte> Replacement => "\\ufffd"u8;

    /// <summary>The text with each lone surrogate made U+FFFD: JSON cannot be written from a string that has one.</summary>
    public static string Valid(string text) => Encoding.UTF8.GetString(Encoding.UTF8.GetBytes(text));

    /// <summary>A copy with every bad byte and lone escape replaced, or null when there is none.</summary>
    public static byte[]? Repair(ReadOnlySpan<byte> json)
    {
        if (Utf8.IsValid(json)) return Escapes(json);
        var text = Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(json));
        return Escapes(text) ?? text;
    }

    static byte[]? Escapes(ReadOnlySpan<byte> json)
    {
        List<int>? lone = null;
        var at = 0;
        while (at < json.Length - 1)
        {
            var slash = json[at..].IndexOf((byte)'\\');
            if (slash < 0 || at + slash + 1 >= json.Length) break;
            at += slash;
            if (json[at + 1] != 'u')
            {
                at += 2;
                continue;
            }
            var unit = Unit(json, at);
            if (unit is >= 0xD800 and <= 0xDBFF && Unit(json, at + 6) is >= 0xDC00 and <= 0xDFFF)
            {
                at += 12;
                continue;
            }
            if (unit is >= 0xD800 and <= 0xDFFF) (lone ??= []).Add(at);
            at += 6;
        }
        if (lone is null) return null;
        var repaired = json.ToArray();
        foreach (var start in lone) Replacement.CopyTo(repaired.AsSpan(start));
        return repaired;
    }

    // The code unit of the \uXXXX escape at this index, or -1 when it is not four hex digits.
    static int Unit(ReadOnlySpan<byte> json, int at)
    {
        if (at + 6 > json.Length || json[at] != '\\' || json[at + 1] != 'u') return -1;
        var unit = 0;
        for (var i = at + 2; i < at + 6; i++)
        {
            var digit = HexDigit(json[i]);
            if (digit < 0) return -1;
            unit = unit << 4 | digit;
        }
        return unit;
    }

    static int HexDigit(byte c) => c switch
    {
        >= (byte)'0' and <= (byte)'9' => c - '0',
        >= (byte)'a' and <= (byte)'f' => c - 'a' + 10,
        >= (byte)'A' and <= (byte)'F' => c - 'A' + 10,
        _ => -1,
    };
}
