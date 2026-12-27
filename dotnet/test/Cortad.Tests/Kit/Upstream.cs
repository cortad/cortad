using System.Collections.Concurrent;
using System.IO.Compression;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;

namespace Cortad.Tests;

/// <summary>
/// Stands in for a provider: OpenAI's chat, whole or streamed, with a tool call when tools are
/// offered and none has answered yet; and a search the app calls on the way.
/// </summary>
sealed class Upstream : IAsyncDisposable
{
    public const string Answer = "Your claim is open.";

    readonly WebApplication _app;

    Upstream(WebApplication app) => _app = app;

    public string Url => _app.Urls.First();

    /// <summary>What the provider received, as it arrived: the body and every header.</summary>
    public ConcurrentQueue<(byte[] Body, Dictionary<string, string> Headers)> Received { get; } = new();

    /// <summary>A streamed answer waits here after its first chunk when a test asks it to.</summary>
    public TaskCompletionSource Gate { get; set; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public static async Task<Upstream> Start(HttpProtocols protocols = HttpProtocols.Http1)
    {
        var app = Apps.Build(protocols);
        var upstream = new Upstream(app);
        app.MapMethods("/search", ["GET", "POST"], () => Results.Text("""{"hits":1}""", "application/json"));
        app.MapPost("/v1/chat/completions", upstream.Chat);
        app.MapPost("/refuse", (HttpContext http) => http.Abort());
        await app.StartAsync();
        return upstream;
    }

    async Task Chat(HttpContext http)
    {
        using var copy = new MemoryStream();
        await http.Request.Body.CopyToAsync(copy);
        var raw = copy.ToArray();
        Received.Enqueue((raw, http.Request.Headers.ToDictionary(h => h.Key, h => h.Value.ToString())));
        using var body = JsonDocument.Parse(raw);
        var stream = body.RootElement.TryGetProperty("stream", out var s) && s.ValueKind == JsonValueKind.True;
        var wantsTool = body.RootElement.TryGetProperty("tools", out var tools) && tools.GetArrayLength() > 0
            && !body.RootElement.GetProperty("messages").EnumerateArray().Any(m => m.GetProperty("role").GetString() == "tool");
        if (!stream)
        {
            await Whole(http, wantsTool);
            return;
        }
        await Streamed(http, wantsTool);
    }

    async Task Whole(HttpContext http, bool wantsTool)
    {
        http.Response.ContentType = "application/json";
        var json = wantsTool
            ? """{"id":"c1","object":"chat.completion","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":null,"tool_calls":[{"id":"call_1","type":"function","function":{"name":"lookup_policy","arguments":"{\"id\":\"P-7\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":12,"completion_tokens":5}}"""
            : """{"id":"c1","object":"chat.completion","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":5}}""";
        var bytes = System.Text.Encoding.UTF8.GetBytes(json);
        if (http.Request.Headers.AcceptEncoding.ToString().Contains("gzip"))
        {
            http.Response.Headers.ContentEncoding = "gzip";
            using var zipped = new MemoryStream();
            using (var gzip = new GZipStream(zipped, CompressionLevel.Fastest, leaveOpen: true)) gzip.Write(bytes);
            bytes = zipped.ToArray();
        }
        await http.Response.Body.WriteAsync(bytes);
    }

    async Task Streamed(HttpContext http, bool wantsTool)
    {
        http.Response.ContentType = "text/event-stream";
        var cut = http.Request.Query.ContainsKey("cut");
        var gated = http.Request.Query.ContainsKey("gate");
        string[] parts = wantsTool ? [] : ["Your claim ", "is open."];
        for (var i = 0; i < parts.Length; i++)
        {
            var content = JsonSerializer.Serialize(parts[i]);
            await Send(http, "data: {\"id\":\"c1\",\"model\":\"gpt-test\",\"choices\":[{\"index\":0,\"delta\":{\"content\":" + content + "}}]}\n\n");
            if (gated && i == 0) await Gate.Task.WaitAsync(TimeSpan.FromSeconds(5));
        }
        if (!cut)
        {
            await Send(http, """data: {"id":"c1","model":"gpt-test","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}""" + "\n\ndata: [DONE]\n\n");
        }
    }

    static async Task Send(HttpContext http, string text)
    {
        await http.Response.WriteAsync(text);
        await http.Response.Body.FlushAsync();
    }

    public ValueTask DisposeAsync() => _app.DisposeAsync();
}
