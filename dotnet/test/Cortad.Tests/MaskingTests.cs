using System.Text;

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
}
