using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Cortad.Tests;

/// <summary>
/// Measures what Cortad adds to each path of an app, against the same work done bare: the two are
/// timed in turn, many times, and the difference of their medians is the cost.
/// </summary>
sealed class Rig : IAsyncDisposable
{
    static readonly byte[] Health = Encoding.ASCII.GetBytes("GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n");

    readonly WebApplication _web;
    readonly Responder _responder = new();
    readonly HttpClient _client = new();
    readonly Socket _raw;
    readonly byte[] _reply = new byte[4096];

    Rig(WebApplication web)
    {
        _web = web;
        var port = new Uri(web.Urls.First()).Port;
        _raw = new Socket(SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
        _raw.Connect(IPAddress.Loopback, port);
    }

    public string Url => _web.Urls.First();

    public static async Task<Rig> Start()
    {
        var web = Apps.Build();
        web.MapGet("/health", async (HttpContext http) =>
        {
            http.Response.ContentLength = 2;
            await http.Response.WriteAsync("ok");
        });
        await web.StartAsync();
        return new Rig(web);
    }

    public ValueTask DisposeAsync()
    {
        _raw.Dispose();
        _responder.Dispose();
        _client.Dispose();
        return _web.DisposeAsync();
    }

    /// <summary>A request served with no model call, through the real server.</summary>
    public void Incoming()
    {
        _raw.Send(Health);
        Request.ReadWhole(_raw, _reply);
    }

    /// <summary>A request the app makes that is not a model call, outside any request.</summary>
    public void OutboundOutsideATurn() => Get();

    /// <summary>The same request made while a turn is open, so it is kept as a step.</summary>
    public void OutboundAsAStep(Turn turn)
    {
        Ambient.Current = turn;
        Get();
        if (turn.Steps.Count >= 150) lock (turn.Gate) turn.Steps.Clear();
    }

    /// <summary>A model call, its request and response kept; the turn is given back unsent.</summary>
    public void ModelCall()
    {
        var turn = new Turn();
        Ambient.Current = turn;
        using var request = new HttpRequestMessage(HttpMethod.Post, _responder.Url + "/v1/chat/completions")
        {
            Content = new StringContent(RuntimeTest.Question, Encoding.UTF8, "application/json"),
        };
        using var response = _client.Send(request);
        using var stream = response.Content.ReadAsStream();
        stream.CopyTo(Stream.Null);
        turn.Release();
    }

    void Get()
    {
        using var response = _client.Send(new HttpRequestMessage(HttpMethod.Get, _responder.Url + "/search"));
        response.Content.ReadAsStream().CopyTo(Stream.Null);
    }

    /// <summary>
    /// What <paramref name="path"/> costs with Cortad watching beyond what it costs bare, in nanoseconds:
    /// short blocks of each, alternating, so a slow moment of the machine lands on both.
    /// </summary>
    public static (double Added, double With, double Bare) Cost(Action path, int each = 300, int blocks = 60)
    {
        var with = new double[blocks];
        var bare = new double[blocks];
        for (var i = 0; i < 100; i++) path();
        for (var block = 0; block < blocks; block++)
        {
            foreach (var watched in block % 2 == 0 ? new[] { false, true } : new[] { true, false })
            {
                if (watched) Watching.Begin();
                else Watching.End();
                (watched ? with : bare)[block] = Time(path, each);
            }
        }
        Watching.End();
        Watching.Begin();
        return (Median(with) - Median(bare), Median(with), Median(bare));
    }

    static double Time(Action path, int count)
    {
        var start = Stopwatch.GetTimestamp();
        for (var i = 0; i < count; i++) path();
        return Stopwatch.GetElapsedTime(start).TotalNanoseconds / count;
    }

    static double Median(double[] values)
    {
        var sorted = values.Order().ToArray();
        return sorted[sorted.Length / 2];
    }
}
