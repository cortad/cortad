using System.Collections.Concurrent;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Cortad.Tests;

/// <summary>
/// Stands in for Cortad: checks each delivery's signature as the API does and keeps the raw turns it
/// carried.
/// </summary>
sealed class Sink : IAsyncDisposable
{
    public const string Key = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx";

    readonly WebApplication _app;
    readonly ConcurrentQueue<JsonDocument> _batches = new();
    int _posts;
    int _attempts;
    int _failing;

    Sink(WebApplication app, string url)
    {
        _app = app;
        Url = url;
    }

    public string Url { get; }

    public int Status { get; set; } = StatusCodes.Status202Accepted;

    /// <summary>The next this many deliveries are answered with <see cref="FailWith"/>.</summary>
    public int Failing { set => Volatile.Write(ref _failing, value); }

    public int FailWith { get; set; } = StatusCodes.Status503ServiceUnavailable;

    /// <summary>Every signed delivery that reached the sink, answered or not.</summary>
    public int Attempts => Volatile.Read(ref _attempts);

    public int Posts => Volatile.Read(ref _posts);

    public IEnumerable<JsonDocument> Batches => _batches;

    public static async Task<Sink> Start()
    {
        var app = Apps.Build();
        Sink? sink = null;
        app.MapPost("/api/v1/turns", async (HttpContext http) =>
        {
            using var copy = new MemoryStream();
            await http.Request.Body.CopyToAsync(copy);
            var body = copy.ToArray();
            if (!Signed(http.Request, body)) return Results.Unauthorized();
            Interlocked.Increment(ref sink!._attempts);
            if (Interlocked.Decrement(ref sink._failing) >= 0) return Results.StatusCode(sink.FailWith);
            using var plain = new GZipStream(new MemoryStream(body), CompressionMode.Decompress);
            sink._batches.Enqueue(await JsonDocument.ParseAsync(plain));
            Interlocked.Increment(ref sink._posts);
            return Results.StatusCode(sink.Status);
        });
        await app.StartAsync();
        return sink = new Sink(app, app.Urls.First());
    }

    static bool Signed(HttpRequest request, byte[] body)
    {
        var secret = Encoding.ASCII.GetBytes(Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Key))).ToLowerInvariant());
        var signed = $"v1.{request.Headers["X-Cortad-Timestamp"]}.{request.Headers["X-Cortad-Nonce"]}.{Convert.ToHexString(SHA256.HashData(body)).ToLowerInvariant()}";
        var expected = "v1=" + Convert.ToHexString(HMACSHA256.HashData(secret, Encoding.UTF8.GetBytes(signed))).ToLowerInvariant();
        return request.Headers["X-Cortad-Key"] == Key[..15] && request.Headers["X-Cortad-Signature"] == expected;
    }

    /// <summary>The raw turns of every delivery so far.</summary>
    public List<JsonElement> Turns() =>
        _batches.SelectMany(b => b.RootElement.GetProperty("raw").EnumerateArray()).ToList();

    /// <summary>Flushes until at least n turns have arrived.</summary>
    public async Task<List<JsonElement>> Wait(int n)
    {
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while (DateTime.UtcNow < deadline)
        {
            await Deming.FlushAsync();
            var turns = Turns();
            if (turns.Count >= n) return turns;
            await Task.Delay(10);
        }
        throw new TimeoutException($"{Turns().Count} turns arrived, wanted {n}");
    }

    public ValueTask DisposeAsync() => _app.DisposeAsync();
}
