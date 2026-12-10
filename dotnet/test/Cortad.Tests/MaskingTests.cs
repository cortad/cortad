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
        using var node = Process.Start(new ProcessStartInfo("node", ["--input-type=module", "-e", script]) { RedirectStandardInput = true, RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8 })!;
        node.StandardInput.Write(JsonSerializer.Serialize(texts));
        node.StandardInput.Close();
        var masked = JsonSerializer.Deserialize<string[]>(node.StandardOutput.ReadToEnd())!;
        node.WaitForExit();
        for (var i = 0; i < texts.Length; i++) Assert.True(masked[i] == Pii.Scrub(texts[i]), $"{JsonSerializer.Serialize(texts[i])}: Node {JsonSerializer.Serialize(masked[i])}, .NET {JsonSerializer.Serialize(Pii.Scrub(texts[i]))}");
    }

    static string Root()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "js", "pii.mjs"))) return dir.FullName;
        throw new FileNotFoundException("js/pii.mjs");
    }
}
