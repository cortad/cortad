using System.Text.RegularExpressions;

namespace Cortad;

/// <summary>
/// What CORTAD_MASK=health masks on top of Pii, and the words an app hides on a turn: js/health.mjs's
/// list in its order, each pattern as written there, and its rules. RegexOptions.ECMAScript keeps \b
/// and \d to ASCII as JavaScript does. test/fixtures/health.json holds the texts every runtime must
/// mask alike.
/// </summary>
internal static class Health
{
    const string Upper = "A-Z\x00C0-\x00D6\x00D8-\x00DE";
    const string Letter = "A-Za-z\x00C0-\x00D6\x00D8-\x00F6\x00F8-\x024F'\x2019-";
    const string Lower = "a-z\x00DF-\x00F6\x00F8-\x00FF";
    const string Word = "[" + Upper + @"](?:\.|[" + Letter + "]*)";
    const string Capitalized = Word + @"(?:[ \t]{1,8}" + Word + "){0,3}";
    const string Name = "(?:" + Capitalized + "|[" + Lower + "][" + Letter + @"]*(?:[ \t]{1,8}[" + Lower + "][" + Letter + "]*)?)";
    const string Month = @"(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\.?";
    const string Day = @"\d{1,2}(?:st|nd|rd|th)?";
    const string Over89 = @"(?:9\d|1[0-4]\d)";

    static readonly (string Label, string Pattern)[] Patterns =
    [
        ("url", @"()(\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\.)[^ \t\r\n""'<>]{0,2048}[^ \t\r\n""'<>.,;:!?)\]])"),
        ("id", @"(\b(?:MRN|NHS|NPI|VIN|[Mm]edical[ \t]{1,8}[Rr]ecord|[Mm]ember|[Pp]olicy|[Aa]ccount|[Aa]cct|[Ll]icen[cs]e|[Pp]atient|[Cc]laim|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \t]{1,8}[Pp]lan|[Cc]ertificate|[Ss]erial|[Pp]late)(?:[ \t]{0,8}(?:ID|Id|id|[Nn]o\.?|[Nn]umber|#))?[ \t]{0,8}[:#=]?[ \t]{0,8})(\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\d[A-Za-z0-9-]{1,40})"),
        ("id", @"()(\b[A-Za-z]{0,3}\d{6,}\b)"),
        ("date", @"()(\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}(?:T\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b)"),
        ("date", @"()(\b(?:" + Month + @"[ \t]{1,8}" + Day + @"(?:,?[ \t]{1,8}\d{4})?|" + Day + @"[ \t]{1,8}(?:of[ \t]{1,8})?" + Month + @"(?:,?[ \t]{1,8}\d{4})?|" + Month + @",?[ \t]{1,8}\d{4})\b)"),
        ("age", @"()(\b" + Over89 + @"[ \t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \t-]{0,8}[Oo]ld)?\b)"),
        ("age", @"(\b[Aa]ged?[ \t]{0,8}:?[ \t]{0,8})(" + Over89 + @"\b)"),
        ("address", @"()(\b\d{1,6}[A-Za-z]?[ \t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\b\.?)"),
        ("address", @"(\b(?:(?:ZIP|[Zz]ip)(?:[ \t]?[Cc]ode)?|[Pp]ost(?:al)?[ \t]?[Cc]ode)[ \t]{0,8}:?[ \t]{0,8})(\d{5}(?:-\d{4})?\b|[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}\b)"),
        ("address", @"()(\b[A-Z]{2}[ \t]{1,8}\d{5}(?:-\d{4})?\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)"),
        ("name", @"(\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\.?[ \t]{1,8})(" + Capitalized + ")"),
        ("name", @"(\b(?:[Mm]y[ \t]{1,8}name[ \t]{1,8}is|[Mm]y[ \t]{1,8}name's|[Nn]ame[ \t]{1,8}is|[Cc]all[ \t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \t]{0,8}[Nn]ame[ \t]{0,8}[:=]|[Pp]atient[ \t]{0,8}[:=]|[Ss]urname[ \t]{0,8}[:=]?)[ \t]{0,8})(" + Name + ")"),
        ("name", @"(\b(?:I[ \t]{1,8}am|I'm|I" + "\x2019" + @"m|[Tt]his[ \t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \t]{1,8}you)[ \t]{0,8},?[ \t]{1,8})(" + Capitalized + ")"),
    ];

    static readonly TimeSpan MostScan = TimeSpan.FromSeconds(2);

    static readonly (Regex Pattern, string To)[] Compiled =
        [.. Patterns.Select(p => (new Regex(p.Pattern, RegexOptions.ECMAScript | RegexOptions.Compiled, MostScan), $"$1[redacted:{p.Label}]"))];

    // A value under one of these keys is the identifier itself, whatever it reads as. Keys compare
    // without case, "_", "-" or spaces.
    static readonly (string Label, Regex Pattern)[] Keys =
    [
        ("name", new Regex(@"^(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)\z")),
        ("date", new Regex(@"^(?:dob|dateofbirth|birthdate|birthday)\z")),
        ("address", new Regex(@"^(?:address(?:line[0-9]?)?|streetaddress|street|city|town|zip|zipcode|postalcode|postcode)\z")),
        ("id", new Regex(@"^(?:mrn|medicalrecordnumber|nhsnumber|memberid|policynumber|insuranceid)\z")),
    ];

    // A JSON key and its string value written out as text, as a tool's arguments carry them.
    static readonly Regex KeyedText = new(@"(""([A-Za-z][A-Za-z0-9_ -]{0,39})""[ \t]*:[ \t]*"")([^""\\\n]+)", RegexOptions.ECMAScript | RegexOptions.Compiled, MostScan);

    static readonly MatchEvaluator MaskKeyed = m => Keyed(m.Groups[2].Value) is { } label ? $"{m.Groups[1].Value}[redacted:{label}]" : m.Value;

    const int MostHidden = 100;
    const int Longest = 200;

    // Only a Latin letter or a digit beside a match makes it part of a longer word: scripts written
    // without spaces between words, Chinese say, are masked wherever the words stand.
    const string Latin = "A-Za-z0-9\x00C0-\x00D6\x00D8-\x00F6\x00F8-\x024F";

    // What JavaScript's trim and \s take as space.
    static readonly char[] Spaces = [.. "\t\n\v\f\r \x00A0\x1680\x2028\x2029\x202F\x205F\x3000\xFEFF", .. Enumerable.Range(0x2000, 11).Select(c => (char)c)];

    /// <summary>The label a value under this key is masked whole as, or null.</summary>
    public static string? Keyed(string? key)
    {
        if (key is null || key.Length > 40) return null;
        var plain = key.Replace(" ", "").Replace("_", "").Replace("-", "").ToLowerInvariant();
        foreach (var (label, pattern) in Keys)
        {
            if (pattern.IsMatch(plain)) return label;
        }
        return null;
    }

    /// <summary>Masks one string of words already through Pii. A text too tangled to scan in time goes whole.</summary>
    public static string Scrub(string text)
    {
        if (text.Length < 2) return text;
        try
        {
            text = KeyedText.Replace(text, MaskKeyed);
            foreach (var (pattern, to) in Compiled) text = pattern.Replace(text, to);
            return text;
        }
        catch (RegexMatchTimeoutException)
        {
            return "[redacted:unscanned]";
        }
    }

    /// <summary>Adds what Deming.Hide was given to a turn's words: at most 100, each trimmed to 200 characters.</summary>
    public static void Hide(HashSet<string> words, IEnumerable<string?> phrases)
    {
        foreach (var phrase in phrases)
        {
            if (phrase is null || words.Count >= MostHidden) continue;
            var trimmed = Cut(phrase.Trim(Spaces), Longest);
            if (trimmed.Length > 0) words.Add(trimmed);
        }
    }

    /// <summary>
    /// The pattern for the words an app hid on a turn: each whole phrase and each word of it, two
    /// characters or more, wherever it stands as a word, in any case, the longest tried first. Null
    /// when there are none.
    /// </summary>
    public static Regex? Hidden(IEnumerable<string> words)
    {
        var all = new List<string>();
        foreach (var phrase in words)
        {
            var p = phrase.Trim(Spaces);
            foreach (var w in p.Split(Spaces, StringSplitOptions.RemoveEmptyEntries).Prepend(p))
            {
                if (Characters(w) >= 2 && !all.Contains(w, StringComparer.Ordinal)) all.Add(w);
            }
        }
        if (all.Count == 0) return null;
        var alternatives = string.Join('|', all.OrderByDescending(Characters).Select(Regex.Escape));
        return new Regex($"(?<![{Latin}])(?:{alternatives})(?![{Latin}])", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, MostScan);
    }

    static int Characters(string text) => text.EnumerateRunes().Count();

    static string Cut(string text, int most)
    {
        var at = 0;
        foreach (var rune in text.EnumerateRunes())
        {
            if (most-- == 0) break;
            at += rune.Utf16SequenceLength;
        }
        return text[..at];
    }
}
