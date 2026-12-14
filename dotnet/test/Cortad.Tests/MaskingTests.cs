using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Cortad.Tests;

public class MaskingTests
{
    [Theory]
    [InlineData("mail ana@example.com now", "mail [redacted:email] now")]
    [InlineData("card 4111 1111 1111 1111 ok", "card [redacted:card] ok")]
    [InlineData("order 1234 5678 9012 3456 ok", "order 1234 5678 9012 3456 ok")]
    [InlineData("key sk-proj-abcdefghijklmnop1234", "key [redacted:apikey]")]
    [InlineData("Authorization: Bearer abc.def.ghijk", "Authorization: [redacted:auth]")]
    [InlineData("ssn 123-45-6789", "ssn [redacted:ssn]")]
    [InlineData("call +962 79 123 4567 now", "call [redacted:phone] now")]
    [InlineData("call 0792004566 or 020 7946 0958", "call [redacted:phone] or [redacted:phone]")]
    [InlineData("call 0792004566 now", "call [redacted:phone] now")]
    [InlineData("p=0.0123456789", "p=0.0123456789")]
    [InlineData("confidence 0.0123456789", "confidence 0.0123456789")]
    [InlineData("Tel.0792004566", "Tel.[redacted:phone]")]
    [InlineData("Tel.020 7946 0958", "Tel.[redacted:phone]")]
    [InlineData("05-11-2026 09:15", "05-11-2026 09:15")]
    [InlineData("on 01-02-2024 10:30 the call", "on 01-02-2024 10:30 the call")]
    [InlineData("06-12-34-56-78", "[redacted:phone]")]
    [InlineData("090-1234-5678", "[redacted:phone]")]
    [InlineData("call 07-92-004566 now", "call [redacted:phone] now")]
    [InlineData("05-11-2026 0792004566", "05-11-2026 [redacted:phone]")]
    [InlineData("order 12345 0792004566", "order 12345 [redacted:phone]")]
    [InlineData("order 12345 123-45-6789", "order 12345 [redacted:ssn]")]
    [InlineData("ref 123456789 020 7946 0958", "ref 123456789 [redacted:phone]")]
    [InlineData("on 05-12-2026 07 92 00 45 66", "on [redacted:phone]")]
    [InlineData("account 1234567890 07 92 00 45 66", "account 1234567890 [redacted:phone]")]
    [InlineData("05-11-2026 020 7946 0958", "[redacted:phone]")]
    [InlineData("415-555-0100 1234", "[redacted:phone] 1234")]
    [InlineData("0792004566 12345", "[redacted:phone] 12345")]
    [InlineData("020 7946 0958 12", "[redacted:phone] 12")]
    [InlineData("from 10.0.0.12 today", "from [redacted:ip] today")]
    [InlineData("https://user:pass@db.local/x", "[redacted:url-cred]db.local/x")]
    [InlineData("-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY----- after", "[redacted:key] after")]
    [InlineData("\u00e9AKIAABCDEFGHIJKLMNOP", "\u00e9[redacted:aws]")]
    public void WordsAreMaskedAsThePackageMasksThem(string text, string masked) => Assert.Equal(masked, Pii.Scrub(text));

    [Fact]
    public void JsonIsMaskedValueByValueAndKeepsItsKeysAndSpellings()
    {
        var masked = Mask.Body(
            """{"id":"chatcmpl-0123456789abcdefghijklmnopqrstuv","model":"gpt-4o","seed":4111111111111111,"big":1e400,"esc":"\u00e9","user":"ana@example.com","messages":[{"role":"user","content":"ana@example.com"}]}"""u8,
            "application/json");

        Assert.Equal(
            """{"id":"chatcmpl-0123456789abcdefghijklmnopqrstuv","model":"gpt-4o","seed":4111111111111111,"big":1e400,"esc":"\u00e9","user":"[redacted:email]","messages":[{"role":"user","content":"[redacted:email]"}]}""",
            masked);
    }

    [Fact]
    public void AnEmailUnderAKeptNameIsMaskedAndEveryOtherIdStays()
    {
        var body = JsonDocument.Parse(Mask.Body("""{"id":"chat:ana@example.com","messages":[{"role":"user","name":"ana@example.com","content":"hi"},{"role":"tool","tool_call_id":"call_0123456789abcdefghijklmnopqrstuv","name":"lookup","content":"ok"}]}"""u8, "application/json")).RootElement;
        var messages = body.GetProperty("messages");

        Assert.Equal("chat:[redacted:email]", body.GetProperty("id").GetString());
        Assert.Equal(["[redacted:email]", "lookup"], messages.EnumerateArray().Select(m => m.GetProperty("name").GetString()));
        Assert.Equal("call_0123456789abcdefghijklmnopqrstuv", messages[1].GetProperty("tool_call_id").GetString());
    }

    [Fact]
    public void AnImageOrASoundSentInlineLeavesAsItsSize()
    {
        var image = string.Concat(Enumerable.Repeat("iVBORw0KGgo", 400));
        var body = Mask.Body(Encoding.UTF8.GetBytes($$$"""{"messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,{{{image}}}"}}]}],"contents":[{"parts":[{"inlineData":{"mimeType":"audio/wav","data":"{{{image}}}"}}]}],"note":{"data":"{{{image}}}"}}"""), "application/json");

        Assert.DoesNotContain("iVBORw0KGgo", body);
        Assert.Equal(3, body.Split("\"[inline 3 KB]\"").Length - 1);
    }

    [Fact]
    public void IdsLeaveAsTheDigestsEveryRuntimeMakes()
    {
        using var fixture = JsonDocument.Parse(File.ReadAllText(PathsTests.Fixture("ids.json")));
        var key = fixture.RootElement.GetProperty("key").GetString()!;
        foreach (var id in fixture.RootElement.GetProperty("ids").EnumerateArray())
        {
            Assert.Equal(id.GetProperty("digest").GetString(), TurnWriter.Digest(key, id.GetProperty("kind").GetString()!, id.GetProperty("id").GetString()!));
        }
    }

    [Fact]
    public void EventsAreMaskedLineByLine()
    {
        var masked = Mask.Body("event: delta\ndata: {\"text\":\"ana@example.com\"}\n\ndata: [DONE]\n\n"u8, "text/event-stream");

        Assert.Equal("event: delta\ndata: {\"text\":\"[redacted:email]\"}\n\ndata: [DONE]\n\n", masked);
    }

    [Fact]
    public void NewlineDelimitedJsonIsMaskedLineByLine()
    {
        var masked = Mask.Body("{\"message\":\"ana@example.com\"}\n{\"done\":true}\n"u8, "application/x-ndjson");

        Assert.Equal("{\"message\":\"[redacted:email]\"}\n{\"done\":true}\n", masked);
    }

    [Fact]
    public void AnythingElseIsMaskedAsWordsAndInvalidBytesAreReplaced()
    {
        var bytes = Encoding.UTF8.GetBytes("plain ana@example.com text").Concat(new byte[] { 0xff }).ToArray();

        Assert.Equal("plain [redacted:email] text\uFFFD", Mask.Body(bytes, "text/plain"));
    }

    [Fact]
    public void BrokenJsonIsMaskedAsWordsNotLeft()
    {
        Assert.Equal("{\"a\": [redacted:email]", Mask.Body("{\"a\": ana@example.com"u8, "application/json"));
    }

    // The npm package's own scrub, run by Node on the same random texts: the pieces each pattern looks
    // for, and the boundaries around them, test/parity.test.mjs's Python check uses alike.
    [Fact]
    public void ThreeThousandRandomTextsMaskAsTheNpmPackageMasksThem()
    {
        string[] pieces = ["Bearer ", "\u00a0", " ", "\u2003", "\n", "ana@example.com", "x.ana@mail.example.co.uk", "4111 1111 1111 1111", "1234 5678 9012 3456", "123-45-6789", "http://u:p@h/", "https://user:pw@db.local:5432/x", "+1 (415) 555-0100", "415.555.0100", "10.0.0.12", "AKIAABCDEFGHIJKLMNOP", "ghp_abcdefghijklmnop1234", "xoxb-1234567890-abc", "AIza" + new string('a', 35), "sk-proj-abcdefghijklmnop1234", "pk_live_abcdefghijklmnopqrst", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop", "GB82WEST12345698765432", new string('a', 31), new string('b', 33), "chatcmpl-0123456789abcdefghijklmnopqrstuv", "\u00e9", "\u65e5\u672c", "@", ".", "-", "_", ":", "/", "x", "1", "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----", "ftp://a:b@c", "a@b.c", "user+tag@sub.example.com"];
        var random = new Random(7);
        var texts = Enumerable.Range(0, 3000).Select(_ => string.Concat(Enumerable.Range(0, 2 + random.Next(8)).Select(_ => pieces[random.Next(pieces.Length)]))).ToArray();
        var pii = Path.Combine(Root(), "js", "pii.mjs");
        var script = $"import {{ scrub }} from {JsonSerializer.Serialize(new Uri(pii).AbsoluteUri)}; const all = JSON.parse(await new Response(process.stdin).text()); process.stdout.write(JSON.stringify(all.map(scrub)));";
        var masked = JsonSerializer.Deserialize<string[]>(Node(script, JsonSerializer.Serialize(texts)))!;
        for (var i = 0; i < texts.Length; i++) Assert.True(masked[i] == Pii.Scrub(texts[i]), $"{JsonSerializer.Serialize(texts[i])}: Node {JsonSerializer.Serialize(masked[i])}, .NET {JsonSerializer.Serialize(Pii.Scrub(texts[i]))}");
    }

    /// <summary>What a module script run by Node writes, given this on its standard input.</summary>
    internal static string Node(string script, string input)
    {
        using var node = Process.Start(new ProcessStartInfo("node", ["--input-type=module", "-e", script]) { RedirectStandardInput = true, RedirectStandardOutput = true, StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8 })!;
        node.StandardInput.Write(input);
        node.StandardInput.Close();
        var output = node.StandardOutput.ReadToEnd();
        node.WaitForExit();
        return output;
    }

    internal static string Root()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "js", "pii.mjs"))) return dir.FullName;
        throw new FileNotFoundException("js/pii.mjs");
    }
}
