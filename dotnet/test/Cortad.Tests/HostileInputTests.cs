using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Cortad.Tests;

public class HostileMaskingTests
{
    [Fact]
    public void ALoneSurrogateEscapeIsReadAsTheReplacementCharacterEverywhereJsonIsMasked()
    {
        Assert.Equal("""{"content":"\ufffd"}""", Mask.Body("""{"content":"\ud83d"}"""u8, "application/json"));
        Assert.Equal("{\"content\":\"\uFFFD [redacted:email]\"}", Mask.Body("""{"content":"\udc00 ana@example.com"}"""u8, "application/json"));
        Assert.Equal("{\"\uFFFD\":\"x\"}", Mask.Body("""{"\ud83d":"x"}"""u8, "application/json"));
        Assert.Equal("data: {\"t\":\"\\ufffd\"}\n\ndata: [DONE]\n\n", Mask.Body("data: {\"t\":\"\\ud83d\"}\n\ndata: [DONE]\n\n"u8, "text/event-stream"));
    }

    [Fact]
    public void AWholePairAndAnEscapedBackslashAreLeftAlone()
    {
        const string whole = """{"a":"\ud83d\ude00","b":"\\ud83d"}""";

        Assert.Equal(whole, Mask.Body(Encoding.UTF8.GetBytes(whole), "application/json"));
    }

    [Theory]
    [InlineData(999)]
    [InlineData(1000)]
    [InlineData(1001)]
    [InlineData(1010)]
    [InlineData(1024)]
    [InlineData(1025)]
    [InlineData(5000)]
    public void JsonNestedPastTheWritersDefaultDepthIsMaskedAndNeverThrows(int depth)
    {
        var arrays = new string('[', depth) + new string(']', depth);
        var objects = string.Concat(Enumerable.Repeat("{\"a\":", depth)) + "1" + new string('}', depth);

        Assert.Equal(arrays, Mask.Body(Encoding.UTF8.GetBytes(arrays), "application/json"));
        Assert.Equal(objects, Mask.Body(Encoding.UTF8.GetBytes(objects), "application/json"));
    }

    [Fact]
    public void TooDeepToReadIsStillMaskedAsWords()
    {
        var deep = new string('[', 5000) + "\"ana@example.com\"" + new string(']', 5000);

        Assert.Contains("[redacted:email]", Mask.Body(Encoding.UTF8.GetBytes(deep), "application/json"));
    }

    /// <summary>Four times the text takes about four times as long; a scan that restarts at every header takes sixteen.</summary>
    [Fact]
    public void TextThatIsMostlyKeyHeadersIsScannedInLinearTime()
    {
        ScrubHeaders(1_000);
        var small = ScrubHeaders(37_500);
        var large = ScrubHeaders(150_000);

        Assert.True(large < small * 8, $"{small:F0} ms for 37,500 headers, {large:F0} ms for 150,000");
    }

    static double ScrubHeaders(int count)
    {
        var text = string.Concat(Enumerable.Repeat("-----BEGIN PRIVATE KEY-----", count));
        var clock = Stopwatch.StartNew();
        var masked = Pii.Scrub(text);
        var ms = clock.Elapsed.TotalMilliseconds;

        Assert.NotEqual("[redacted:unscanned]", masked);
        return ms;
    }

    [Theory]
    [InlineData("Bearer\u00a0abcdefghijklmnopqr", "[redacted:auth]")]
    [InlineData("Bearer\u2003abcdefghijklmnopqr", "[redacted:auth]")]
    [InlineData("Bearer\u2028abcdefghijklmnopqr", "[redacted:auth]")]
    [InlineData("Bearer\ufeffabcdefghijklmnopqr", "[redacted:auth]")]
    [InlineData("https://user:pa\u00a0ss@db.local/x", "https://user:pa\u00a0[redacted:email]/x")]
    [InlineData("https://us\u2003er:pass@db.local/x", "https://us\u2003er:[redacted:email]/x")]
    public void AUnicodeSpaceSeparatesAsItDoesInJavaScript(string text, string masked) => Assert.Equal(masked, Pii.Scrub(text));
}

public class HostileRequestTests : RuntimeTest
{
    const string Lone = "\\ud83d";

    static string Nested(int depth) => $"{{\"model\":\"m\",\"messages\":[{{\"role\":\"user\",\"content\":\"hi\"}}],\"x\":{new string('[', depth)}{new string(']', depth)}}}";

    [Fact]
    public async Task ALoneSurrogateInWhatTheAppForwardsAndWhatItReturnsDoesNotTakeTheAppDown()
    {
        await using var app = Apps.Build();
        app.MapPost("/ask", async (HttpContext http) =>
        {
            using var _ = await System.Text.Json.JsonDocument.ParseAsync(http.Request.Body);
            await Chat(new HttpClient(), Model.Url, $$"""{"model":"m","messages":[{"role":"user","content":"{{Lone}}"}],"{{Lone}}":1}""");
            http.Response.ContentType = "application/json";
            await http.Response.WriteAsync($$"""{"reply":"{{Lone}}"}""");
        });
        app.MapGet("/ok", async () =>
        {
            await Chat(new HttpClient(), Model.Url);
            return "ok";
        });
        await app.StartAsync();
        var client = new HttpClient();

        using var hostile = await client.PostAsync(app.Urls.First() + "/ask", new StringContent($$"""{"userId":"{{Lone}}","conversationId":"{{Lone}}"}""", Encoding.UTF8, "application/json"));
        Assert.Equal("""{"reply":"\ud83d"}""", await hostile.Content.ReadAsStringAsync());
        var first = Assert.Single(await Sink.Wait(1));
        await client.GetStringAsync(app.Urls.First() + "/ok");
        var turns = await Sink.Wait(2);

        Assert.Equal(Convert.ToHexString(SHA256.HashData("cortad:user:\uFFFD"u8)).ToLowerInvariant(), first.GetProperty("user").GetString());
        Assert.Equal("body", first.GetProperty("user_source").GetString());
        Assert.Equal("\uFFFD", first.GetProperty("conversation").GetString());
        Assert.Equal("""{"reply":"\ufffd"}""", first.GetProperty("delivered").GetProperty("text").GetString());
        Assert.False(Watching.Inbound.IsOff);
        Assert.False(Watching.Sending.IsOff);
        Assert.Equal(2, turns.Count);
    }

    [Theory]
    [InlineData(1001)]
    [InlineData(1500)]
    public async Task JsonTooDeepForTheWriterDoesNotTakeTheAppDown(int depth)
    {
        await using var app = Apps.Build();
        app.MapGet("/", async () =>
        {
            await Chat(new HttpClient(), Model.Url, Nested(depth));
            return "ok";
        });
        await app.StartAsync();
        await new HttpClient().GetStringAsync(app.Urls.First());
        await new HttpClient().GetStringAsync(app.Urls.First());

        var turns = await Sink.Wait(2);

        Assert.All(turns, t => Assert.Single(t.GetProperty("calls").EnumerateArray()));
        Assert.False(Watching.Sending.IsOff);
    }

    [Fact]
    public async Task ABodyWithInvalidUtf8InAnIdCostsTheTurnItsPersonAndNothingElse()
    {
        await using var app = Apps.Build();
        app.MapPost("/", async (HttpContext http) =>
        {
            using var copy = new MemoryStream();
            await http.Request.Body.CopyToAsync(copy);
            await Chat(new HttpClient(), Model.Url);
            return "ok";
        });
        await app.StartAsync();
        var bytes = Encoding.UTF8.GetBytes("""{"userId":"a""").Concat(new byte[] { 0xff, 0xfe }).Concat("\"}"u8.ToArray()).ToArray();
        using var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = new("application/json");
        await new HttpClient().PostAsync(app.Urls.First(), content);

        var turn = Assert.Single(await Sink.Wait(1));

        Assert.Equal("body", turn.GetProperty("user_source").GetString());
        Assert.Equal(Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("cortad:user:a\uFFFD\uFFFD"))).ToLowerInvariant(), turn.GetProperty("user").GetString());
    }

    [Fact]
    public async Task ATurnThatCannotBeEncodedIsDroppedSendingStopsWithOneWarningAndTheAppGoesOn()
    {
        var said = new StringWriter();
        var stderr = Console.Error;
        Console.SetError(said);
        try
        {
            Turns.Send(type: null);
            await Task.Delay(300);
            Turns.Send();
            Turns.Send();
            await Task.Delay(300);
        }
        finally
        {
            Console.SetError(stderr);
        }

        Assert.True(Watching.Sending.IsOff);
        Assert.Equal(1, said.ToString().Split("sending turns").Length - 1);
        Assert.Empty(Sink.Turns());
        Assert.Equal(0, ByteBuffer.Held);
    }

    [Theory]
    [InlineData("ct_ing_ab\ncdefghijklmnopqrstuvwx")]
    [InlineData("ct_ing_abcdefghijklmnopqrstuvwx\n")]
    [InlineData("ct_ing_abcdefgh ijklmnop")]
    public void AKeyWithWhitespaceInItIsNotACortadKey(string key) => Assert.False(Settings.IsCortadKey(key));
}
