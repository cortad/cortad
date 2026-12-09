using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace Cortad.Tests;

/// <summary>What Cortad does to the server it watches: nothing a client or the app can tell.</summary>
public class ServerTests : RuntimeTest
{
    const string Words = "Your claim is open.";

    public static TheoryData<string> Ways =>
        ["write", "body stream", "body writer", "start then write", "send file", "complete", "unbuffered", "json result", "head"];

    [Theory]
    [MemberData(nameof(Ways))]
    public async Task EveryWayOfAnsweringReachesThePersonAsItDoesWithoutCortad(string way)
    {
        var file = Path.GetTempFileName();
        await File.WriteAllTextAsync(file, Words);
        try
        {
            await using var app = Apps.Build();
            app.MapMethods("/{way}", ["GET", "HEAD"], (HttpContext http, string way) => Answer(http, way, file));
            await app.StartAsync();

            var bare = await Bare(() => Fetch(app.Urls.First(), way));
            var watched = await Fetch(app.Urls.First(), way);

            Assert.Equal(bare, watched);
            if (way != "head") Assert.Contains(Words, watched.Body);
        }
        finally
        {
            File.Delete(file);
        }
    }

    [Theory]
    [InlineData("write")]
    [InlineData("body stream")]
    [InlineData("body writer")]
    [InlineData("start then write")]
    [InlineData("complete")]
    [InlineData("json result")]
    public async Task WhatTheAppWritesAfterItsFirstModelCallIsWhatThePersonReceived(string way)
    {
        await using var app = Apps.Build();
        app.MapGet("/{way}", (HttpContext http, string way) => Answer(http, way, ""));
        await app.StartAsync();
        await new HttpClient().GetAsync($"{app.Urls.First()}/{Uri.EscapeDataString(way)}");

        var delivered = Assert.Single(await Sink.Wait(1)).GetProperty("delivered");
        Assert.Contains(Words, delivered.GetProperty("text").GetString());
    }

    [Fact]
    public async Task ABodyThatIsCompressedOrSentAsAFileIsNotKeptAsWhatThePersonReceived()
    {
        var file = Path.GetTempFileName();
        await File.WriteAllTextAsync(file, Words);
        try
        {
            await using var app = Apps.Build();
            app.MapGet("/zipped", async (HttpContext http) =>
            {
                await Chat(new HttpClient(), Model.Url);
                http.Response.ContentType = "text/plain";
                http.Response.Headers.ContentEncoding = "gzip";
                await using var zip = new System.IO.Compression.GZipStream(http.Response.Body, System.IO.Compression.CompressionLevel.Fastest);
                await zip.WriteAsync(Encoding.UTF8.GetBytes(Words));
            });
            app.MapGet("/file", async (HttpContext http) =>
            {
                await Chat(new HttpClient(), Model.Url);
                http.Response.ContentType = "text/plain";
                await http.Response.SendFileAsync(file);
            });
            await app.StartAsync();
            foreach (var path in new[] { "zipped", "file" }) await new HttpClient().GetAsync($"{app.Urls.First()}/{path}");

            var turns = await Sink.Wait(2);
            Assert.All(turns, turn => Assert.False(turn.TryGetProperty("delivered", out _)));
        }
        finally
        {
            File.Delete(file);
        }
    }

    [Fact]
    public async Task AnAnswerStreamedToThePersonReachesThemChunkByChunk()
    {
        var released = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var app = Apps.Build();
        app.MapGet("/", async (HttpContext http) =>
        {
            await Chat(new HttpClient(), Model.Url);
            http.Response.ContentType = "text/event-stream";
            await http.Response.WriteAsync("data: one\n\n");
            await http.Response.Body.FlushAsync();
            await released.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await http.Response.WriteAsync("data: two\n\n");
        });
        await app.StartAsync();
        using var response = await new HttpClient().GetAsync(app.Urls.First(), HttpCompletionOption.ResponseHeadersRead);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync());

        Assert.Equal("data: one", await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(5)));
        released.SetResult();
        Assert.Contains("data: two", await reader.ReadToEndAsync());
        var delivered = Assert.Single(await Sink.Wait(1)).GetProperty("delivered");
        Assert.Equal("data: one\n\ndata: two\n\n", delivered.GetProperty("text").GetString());
    }

    [Theory]
    [InlineData("pipe")]
    [InlineData("json")]
    [InlineData("copy")]
    [InlineData("rewind")]
    public async Task TheBodyOfARequestIsReadByTheAppAsItIsWithoutCortad(string how)
    {
        const string body = """{"conversationId":"conv-body-0001","note":"a request body"}""";
        await using var app = Apps.Build();
        app.MapPost("/{how}", async (HttpContext http, string how) => await Read(http, how));
        await app.StartAsync();
        async Task<string> Post()
        {
            using var response = await new HttpClient().PostAsync($"{app.Urls.First()}/{how}", new StringContent(body, Encoding.UTF8, "application/json"));
            return await response.Content.ReadAsStringAsync();
        }

        var bare = await Bare(Post);
        var watched = await Post();

        Assert.Equal(body, watched);
        Assert.Equal(bare, watched);
    }

    async Task Answer(HttpContext http, string way, string file)
    {
        await Chat(new HttpClient(), Model.Url);
        var bytes = Encoding.UTF8.GetBytes(Words);
        var response = http.Response;
        if (way != "json result") response.ContentType = "text/plain";
        switch (way)
        {
            case "body stream":
                await response.Body.WriteAsync(bytes);
                await response.Body.FlushAsync();
                break;
            case "body writer":
                bytes.CopyTo(response.BodyWriter.GetSpan(bytes.Length));
                response.BodyWriter.Advance(bytes.Length);
                await response.BodyWriter.FlushAsync();
                break;
            case "start then write":
                await response.StartAsync();
                await response.WriteAsync(Words);
                break;
            case "send file":
                await response.SendFileAsync(file);
                break;
            case "complete":
                await response.WriteAsync(Words);
                await response.CompleteAsync();
                break;
            case "unbuffered":
                http.Features.Get<IHttpResponseBodyFeature>()!.DisableBuffering();
                await response.WriteAsync(Words);
                break;
            case "json result":
                await response.WriteAsJsonAsync(new { answer = Words });
                break;
            default:
                await response.WriteAsync(Words);
                break;
        }
    }

    static async Task<string> Read(HttpContext http, string how)
    {
        switch (how)
        {
            case "pipe":
                var read = await http.Request.BodyReader.ReadAsync();
                var text = Encoding.UTF8.GetString(read.Buffer);
                http.Request.BodyReader.AdvanceTo(read.Buffer.End);
                return text;
            case "json":
                return (await http.Request.ReadFromJsonAsync<JsonElement>()).GetRawText();
            case "rewind":
                http.Request.EnableBuffering();
                await http.Request.Body.CopyToAsync(Stream.Null);
                http.Request.Body.Position = 0;
                return await new StreamReader(http.Request.Body).ReadToEndAsync();
            default:
                return await new StreamReader(http.Request.Body).ReadToEndAsync();
        }
    }

    static async Task<(int Status, string Headers, string Body)> Fetch(string url, string way)
    {
        using var request = new HttpRequestMessage(way == "head" ? HttpMethod.Head : HttpMethod.Get, $"{url}/{Uri.EscapeDataString(way)}");
        using var response = await new HttpClient().SendAsync(request);
        var headers = string.Join(';', response.Headers.Concat(response.Content.Headers)
            .Where(h => h.Key is not "Date").OrderBy(h => h.Key).Select(h => $"{h.Key}={string.Join(',', h.Value)}"));
        return ((int)response.StatusCode, headers, await response.Content.ReadAsStringAsync());
    }

    static async Task<T> Bare<T>(Func<Task<T>> run)
    {
        Watching.End();
        try { return await run(); }
        finally { Watching.Begin(); }
    }
}
