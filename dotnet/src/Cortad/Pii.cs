using System.Text;
using System.Text.RegularExpressions;

namespace Cortad;

/// <summary>
/// Secrets and personal identifiers, masked in every word a turn carries before it leaves the app:
/// the list js/pii.mjs holds, in its order, with the same patterns. RegexOptions.ECMAScript keeps
/// \b, \d and \w to ASCII as JavaScript does, so a boundary beside an accented letter still masks;
/// it does the same to \s, which JavaScript does not, so the space class is written out.
/// </summary>
internal static class Pii
{
    // What JavaScript's \s matches, for the inside of a character class.
    const string Space = @"\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

    static readonly (string Label, string Pattern)[] Patterns =
    [
        // The body may not hold another BEGIN: text that is mostly headers would otherwise scan 8 KiB from each.
        ("key", @"-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:(?!-----BEGIN )[\s\S]){0,8192}?-----END [A-Z ]{0,40}PRIVATE KEY-----"),
        ("jwt", @"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),
        ("aws", @"\b(?:AKIA|ASIA|AIDA|AROA|AGPA)[0-9A-Z]{16}\b"),
        ("github", @"\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b"),
        ("slack", @"\bxox[abposr]-[A-Za-z0-9-]{10,}"),
        ("gcp", @"\bAIza[0-9A-Za-z_-]{35}\b"),
        ("apikey", @"\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}"),
        ("auth", $@"\b[Bb][Ee][Aa][Rr][Ee][Rr][{Space}]+[A-Za-z0-9._~+/=-]{{12,}}"),
        ("url-cred", $@"(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{{0,30}}://[^{Space}/@:]{{1,256}}:[^{Space}/@]{{1,256}}@"),
        ("email", @"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}\b"),
        ("ssn", @"\b\d{3}-\d{2}-\d{4}\b"),
        ("card", @"\b\d(?:[ -]?\d){12,18}\b"),
        ("iban", @"\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b"),
        ("phone", @"\+\d[\d ()-]{6,}\d|\b\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\b0[1-9](?:[ -]?\d){7,10}\b"),
        ("ip", @"\b\d{1,3}(?:\.\d{1,3}){3}\b"),
        ("token", @"[A-Za-z0-9_-]{32,}"),
    ];

    static readonly Regex Any = Alternation(Patterns, "");

    // The kinds after card, and one of them matched where a search starts.
    static readonly (string Label, string Pattern)[] AfterCard = Patterns[(Array.FindIndex(Patterns, p => p.Label == "card") + 1)..];
    static readonly Regex AtStart = Alternation(AfterCard, @"\G");

    static Regex Alternation((string Label, string Pattern)[] kinds, string anchor) => new(
        $"{anchor}(?:{string.Join('|', kinds.Select(p => $"({p.Pattern})"))})",
        RegexOptions.ECMAScript | RegexOptions.Compiled,
        TimeSpan.FromSeconds(2));

    static readonly Regex DateHour = new(@"^\d{2}-\d{2}-\d{4} \d{1,2}$", RegexOptions.ECMAScript);

    // The one pattern a value under a kept name (an id, a name) still goes through: either can be an
    // email address, and masking one leaves every other id as the evaluation needs it.
    static readonly Regex Email = new(Patterns.First(p => p.Label == "email").Pattern, RegexOptions.ECMAScript | RegexOptions.Compiled, TimeSpan.FromSeconds(2));

    public static string Emails(string text)
    {
        if (text.Length < 7) return text;
        try
        {
            return Email.Replace(text, "[redacted:email]");
        }
        catch (RegexMatchTimeoutException)
        {
            return "[redacted:unscanned]";
        }
    }

    /// <summary>Masks one string of words. A text too tangled to scan in time goes whole, never unmasked.</summary>
    public static string Scrub(string text)
    {
        if (text.Length < 7) return text;
        try
        {
            var spans = Spans(text);
            if (spans.Count == 0) return text;
            var masked = new StringBuilder(text.Length);
            var last = 0;
            foreach (var (label, start, end) in spans)
            {
                masked.Append(text, last, start - last).Append("[redacted:").Append(label).Append(']');
                last = end;
            }
            return masked.Append(text, last, text.Length - last).ToString();
        }
        catch (RegexMatchTimeoutException)
        {
            return "[redacted:unscanned]";
        }
    }

    // Each span of text to mask, in order. A card candidate that fails the Luhn check is not masked as a
    // card. The kinds after card are tried at its start, and the scan goes on from the first separator
    // inside it, so a number at its start or inside it is still found, as in 415-555-0100 1234,
    // order 12345 123-45-6789 and on 05-12-2026 07 92 00 45 66. Spans that overlap are masked as one, under
    // the label of the first, so a date written right before a number can be masked with it:
    // on 05-12-2026 07 92 00 45 66 gives on [redacted:phone].
    static List<(string Label, int Start, int End)> Spans(string text)
    {
        var spans = new List<(string Label, int Start, int End)>();
        var match = Any.Match(text);
        while (match.Success)
        {
            var label = LabelOf(Patterns, match);
            if (label == "card" && !Luhn(match.Value))
            {
                var first = AtStart.Match(text, match.Index);
                if (first.Success) Add(spans, text, LabelOf(AfterCard, first), first);
                var separator = match.Value.IndexOfAny([' ', '-']);
                match = Any.Match(text, match.Index + (separator < 0 ? match.Length : separator));
                continue;
            }
            Add(spans, text, label, match);
            match = match.NextMatch();
        }
        return spans;
    }

    static string LabelOf((string Label, string Pattern)[] kinds, Match match)
    {
        var group = 1;
        while (!match.Groups[group].Success) group++;
        return kinds[group - 1].Label;
    }

    // Adds a match to spans, joined to the last span if they overlap, unless it is a phone match that is part
    // of a number or a date.
    static void Add(List<(string Label, int Start, int End)> spans, string text, string label, Match match)
    {
        if (label == "phone" && (InsideNumber(text, match.Index) || DateAndTime(text, match.Index, match.Value))) return;
        var end = match.Index + match.Length;
        if (spans.Count > 0 && match.Index < spans[^1].End)
        {
            var (last, start, lastEnd) = spans[^1];
            spans[^1] = (last, start, Math.Max(lastEnd, end));
            return;
        }
        spans.Add((label, match.Index, end));
    }

    // A phone match that starts with 0 right after a digit and a ".", as the fraction of 0.0123456789
    // does, is the rest of a number and is left as it is. Anything else, "Tel.0792004566" included, is masked.
    static bool InsideNumber(string text, int at) =>
        at >= 2 && text[at] == '0' && text[at - 1] == '.' && text[at - 2] is >= '0' and <= '9';

    // A phone match that is exactly dd-mm-yyyy and an hour, followed by a ":", is a date and its time, as in
    // 05-11-2026 09:15. 07-92-004566 is masked.
    static bool DateAndTime(string text, int at, string match) =>
        at + match.Length < text.Length && text[at + match.Length] == ':' && DateHour.IsMatch(match);

    static bool Luhn(string digits)
    {
        int sum = 0, count = 0;
        var doubled = false;
        for (var i = digits.Length - 1; i >= 0; i--)
        {
            var c = digits[i];
            if (c is < '0' or > '9') continue;
            var v = c - '0';
            if (doubled && (v *= 2) > 9) v -= 9;
            sum += v;
            count++;
            doubled = !doubled;
        }
        return count >= 13 && sum % 10 == 0;
    }
}
