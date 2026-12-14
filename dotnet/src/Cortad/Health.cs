using System.Text.RegularExpressions;

namespace Cortad;

/// <summary>
/// What CORTAD_MASK=health masks on top of Pii, and the words an app hides on a turn: js/health.mjs's
/// list in its order, each pattern labelled by its HIPAA Safe Harbor category and written as it is
/// there, and its rules. RegexOptions.ECMAScript keeps \b and \d to ASCII as JavaScript does.
/// test/fixtures/health.json holds the texts every runtime must mask alike.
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

    // A cue's tail ("ID", "no.", "number", "#", ":") and the values a cue names.
    const string Suffix = @"(?:[ \t]{0,8}(?:ID|Id|id|[Nn]o\.?|[Nn]umber|#))?[ \t]{0,8}[:#=]?[ \t]{0,8}";
    const string Numbered = @"[ \t]{0,8}(?:ID|[Nn]o\.?|[Nn]umber|#)";
    const string Number = @"\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\d[A-Za-z0-9-]{1,40}";
    const string Plate = @"\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}[ -]?\d[A-Za-z0-9-]{1,40}";
    const string Dialed = @"\+?\(?\d[\d \t().-]{5,24}\d";
    // A number Pii already masked is labelled again by the cue before it: an NHS number reads as a phone.
    const string Scrubbed = @"\(?\[redacted:(?:phone|card|ssn|iban)\]";
    // Inline media after Pii, which may have masked runs of it as [redacted:token].
    const string Media = @"/[A-Za-z0-9.+-]{1,40};base64,[A-Za-z0-9+/=_:\[\]-]*";
    // Medicare's beneficiary identifier: its letters leave out B, I, L, O, S and Z.
    const string Mbi = "AC-HJKMNP-RT-Y";
    const string Hex = "[0-9A-Fa-f]{1,4}";

    static string Cued(string cues, string value = Scrubbed + "|" + Number) => @"(\b(?:" + cues + ")" + Suffix + ")(" + value + ")";

    static readonly (string Label, string Pattern)[] Patterns =
    [
        ("url", @"()(\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\.)[^ \t\r\n""'<>]{0,2048}[^ \t\r\n""'<>.,;:!?)\]])"),
        ("photo", @"()(\bdata:(?:image|video)" + Media + ")"),
        ("biometric", @"()(\bdata:audio" + Media + ")"),
        ("biometric", @"(\b(?:[Ff]ingerprint|[Ff]ace[ \t]?print|[Vv]oice[ \t]?print|[Rr]etinal?[ \t]{1,8}scan|[Ii]ris[ \t]{1,8}scan|[Bb]iometric)(?:[ \t]{1,8}(?:ID|[Tt]emplate|[Hh]ash|[Dd]ata))?[ \t]{0,8}[:=][ \t]{0,8})([^ \t\r\n""',;]{4,2048})"),
        ("fax", Cued("FAX|[Ff]ax", Scrubbed + "|" + Dialed)),
        ("phone", Cued(@"PHONE|[Pp]hone|[Tt]elephone|TEL|[Tt]el\.?|[Mm]obile|[Cc]ell[ \t]?[Pp]hone|[Cc]ontact[ \t]{1,8}[Nn]umber", Dialed)),
        ("ssn", Cued(@"SSN|[Ss]ocial[ \t]{1,8}[Ss]ecurity", @"\d{3}[ \t-]?\d{2}[ \t-]?\d{4}\b")),
        ("mrn", Cued(@"MRN|NHS|[Mm]edical[ \t]{1,8}[Rr]ecords?|[Pp]atient")),
        ("health-plan", Cued(@"[Mm]ember|[Pp]olicy|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \t]{1,8}[Pp]lan|[Cc]laim|MBI|[Mm]edica(?:re|id)" + Numbered + "|[Gg]roup" + Numbered)),
        ("health-plan", @"()(\b[1-9][" + Mbi + "][" + Mbi + @"0-9]\d-?[" + Mbi + "][" + Mbi + @"0-9]\d-?[" + Mbi + @"]{2}\d{2}\b)"),
        ("account", Cued("[Aa]ccount|[Aa]cct|[Ii]nvoice")),
        ("vehicle", Cued(@"VIN|[Vv]ehicle|[Ll]icen[cs]e[ \t]{1,8}[Pp]late|[Pp]late|[Rr]egistration" + Numbered, Scrubbed + "|" + Plate)),
        ("license", Cued("[Ll]icen[cs]e|[Cc]ertificate|[Pp]assport|DEA|NPI")),
        ("device", Cued("[Ss]erial|S/N|SN|[Dd]evice|UDI|IMEI")),
        ("device", @"()(\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\b)"),
        ("ip", @"()(\b(?:" + Hex + ":){7}" + Hex + @"\b|\b(?:" + Hex + ":){1,7}:" + Hex + "(?::" + Hex + @"){0,6}\b)"),
        ("id", Cued("ID|[Ii]dentifier|[Cc]ase" + Numbered + "|[Rr]eference" + Numbered + "|[Tt]ax" + Numbered, Number)),
        ("id", @"()(\b[A-Za-z]{0,3}\d{6,}\b)"),
        ("vehicle", @"()(\b[A-HJ-NPR-Z0-9]{8}[0-9X][A-HJ-NPR-Z0-9]{2}\d{6}\b)"),
        ("date", @"()(\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}(?:T\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b)"),
        ("date", @"()(\b(?:" + Month + @"[ \t]{1,8}" + Day + @"(?:,?[ \t]{1,8}\d{4})?|" + Day + @"[ \t]{1,8}(?:of[ \t]{1,8})?" + Month + @"(?:,?[ \t]{1,8}\d{4})?|" + Month + @",?[ \t]{1,8}\d{4})\b)"),
        ("date", @"(\b(?:[Aa]dmitted|[Dd]ischarged|[Dd]ied|[Bb]orn|DOB|[Dd]ate[ \t]{1,8}of[ \t]{1,8}(?:[Bb]irth|[Dd]eath|[Aa]dmission|[Dd]ischarge|[Ss]ervice))(?:[ \t]{1,8}on)?[ \t]{0,8}:?[ \t]{0,8})(\d{1,2}[/-]\d{1,2}\b)"),
        ("age", @"()(\b" + Over89 + @"[ \t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \t-]{0,8}[Oo]ld)?\b)"),
        ("age", @"(\b[Aa]ged?[ \t]{0,8}:?[ \t]{0,8})(" + Over89 + @"\b)"),
        ("address", @"()(\b\d{1,6}[A-Za-z]?[ \t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\b\.?)"),
        ("address", @"(\b(?:(?:ZIP|[Zz]ip)(?:[ \t]?[Cc]ode)?|[Pp]ost(?:al)?[ \t]?[Cc]ode)[ \t]{0,8}:?[ \t]{0,8})(\d{5}(?:-\d{4})?\b|[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}\b)"),
        ("address", @"()(\b[A-Z]{2}[ \t]{1,8}\d{5}(?:-\d{4})?\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)"),
        ("address", @"(\b(?:[Cc]ity|[Tt]own|[Cc]ounty|[Pp]recinct)[ \t]{0,8}[:=][ \t]{0,8}|\b(?:[Ll]ives?|[Ll]iving|[Rr]esides?|[Rr]esiding)[ \t]{1,8}in[ \t]{1,8})(" + Capitalized + ")"),
        ("address", @"()(\b(?:" + Word + @"[ \t]{1,8}){1,3}(?:County|Parish|Borough)\b)"),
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
        ("name", new Regex(@"^(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)?name|patient)\z")),
        ("date", new Regex(@"^(?:dob|dod|dateofbirth|birthdate|birthday|dateofdeath|deathdate|admissiondate|admitdate|dischargedate)\z")),
        ("address", new Regex(@"^(?:(?:home|mailing|street)?address(?:line[0-9]?)?|street|city|town|county|precinct|zip|zipcode|postalcode|postcode|latitude|longitude|lat|lng|lon|geo|geolocation|coordinates)\z")),
        ("phone", new Regex(@"^(?:phone|phonenumber|telephone|tel|mobile|mobilenumber|cellphone)\z")),
        ("fax", new Regex(@"^(?:fax|faxnumber)\z")),
        ("email", new Regex(@"^(?:email|emailaddress)\z")),
        ("ssn", new Regex(@"^(?:ssn|socialsecuritynumber)\z")),
        ("mrn", new Regex(@"^(?:mrn|medicalrecordnumber|patientid|nhsnumber)\z")),
        ("health-plan", new Regex(@"^(?:memberid|membernumber|policynumber|policyid|insuranceid|insurancenumber|subscriberid|groupnumber|beneficiaryid|healthplanid|mbi|medicareid|medicaidid|claimnumber|claimid)\z")),
        ("account", new Regex(@"^(?:accountnumber|acctnumber|bankaccount|iban|cardnumber)\z")),
        ("license", new Regex(@"^(?:licen[cs]enumber|drivers?licen[cs]e|passport|passportnumber|certificatenumber|npi|dea)\z")),
        ("vehicle", new Regex(@"^(?:vin|licen[cs]eplate|plate|platenumber|vehicleid)\z")),
        ("device", new Regex(@"^(?:serial|serialnumber|deviceid|udi|imei|macaddress)\z")),
        ("ip", new Regex(@"^(?:ip|ipaddress)\z")),
        ("biometric", new Regex(@"^(?:fingerprint|voiceprint|faceprint|biometric|biometrics)\z")),
        ("photo", new Regex(@"^(?:photo|photograph|picture|avatar|headshot|selfie|portrait|profilephoto|profilepicture)\z")),
        ("id", new Regex(@"^(?:username|nationalid|governmentid|taxid)\z")),
    ];

    const int MostHidden = 100;
    const int Longest = 200;

    // Only a Latin letter or a digit beside a match makes it part of a longer word: scripts written
    // without spaces between words, Chinese say, are masked wherever the words stand.
    const string Latin = "A-Za-z0-9\x00C0-\x00D6\x00D8-\x00F6\x00F8-\x024F";

    // What JavaScript's trim and \s take as space.
    static readonly char[] Spaces = [.. "\t\n\v\f\r \x00A0\x1680\x2028\x2029\x202F\x205F\x3000\xFEFF", .. Enumerable.Range(0x2000, 11).Select(c => (char)c)];

    // A bare `name` stays where it names a tool, a function, an error or a signal: in an object that also
    // holds one of ToolKeys with an object under it (or a string under "arguments"), or a type in
    // ToolTypes, or that sits under one of Naming. Every other is a person's: a plain value beside a name
    // is as likely an intake form's answer as a tool's.
    public static readonly HashSet<string> ToolKeys = new(StringComparer.Ordinal) { "arguments", "input", "parameters", "args", "input_schema", "inputSchema", "response" };

    // ToolKeys' rule for JSON text, read from the first character of the value.
    public static bool ToolStart(string key, string text, int at) =>
        at < text.Length && (text[at] == '{' || (key == "arguments" && text[at] == '"'));
    public static readonly HashSet<string> ToolTypes = new(StringComparer.Ordinal) { "function", "tool", "tool_use", "function_call", "tool-call" };
    public static readonly HashSet<string> Naming = new(StringComparer.Ordinal) { "error", "function", "signals" };

    static string Plain(string key) => key.Replace(" ", "").Replace("_", "").Replace("-", "").ToLowerInvariant();

    public static bool Bare(string key) => Plain(key) == "name";

    /// <summary>The label a value under this key is masked whole as, or null.</summary>
    public static string? Keyed(string? key)
    {
        if (key is null || key.Length > 40) return null;
        var plain = Plain(key);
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
            text = KeyedText.Mask(text);
            foreach (var (pattern, to) in Compiled) text = pattern.Replace(text, to);
            return text;
        }
        catch (RegexMatchTimeoutException)
        {
            return "[redacted:unscanned]";
        }
    }

    /// <summary>
    /// Adds what Deming.Hide was given to a request's words: at most 100, each trimmed to 200 characters.
    /// False when one did not fit: past the 100th, or cut.
    /// </summary>
    public static bool Hide(HashSet<string> words, IEnumerable<string?> phrases)
    {
        var fit = true;
        foreach (var phrase in phrases)
        {
            var full = phrase?.Trim(Spaces);
            if (string.IsNullOrEmpty(full)) continue;
            var trimmed = Cut(full, Longest);
            if (trimmed.Length < full.Length) fit = false;
            if (words.Count < MostHidden || words.Contains(trimmed)) words.Add(trimmed);
            else fit = false;
        }
        return fit;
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
