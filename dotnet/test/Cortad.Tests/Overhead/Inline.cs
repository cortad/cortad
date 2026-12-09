using System.Diagnostics;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace Cortad.Tests;

/// <summary>
/// Cortad's own work on each path, with no network and no server in the way: the framework's events
/// are handed to the observers directly, shaped as the framework shapes them, and the same work is
/// timed without them. What the framework spends writing the events is not in these numbers; the
/// end-to-end ones in Rig have it, and the noise of a loopback round trip.
/// </summary>
sealed class Inline
{
    // The payloads the framework writes, as far as Cortad reads them: private types there, same names here.
    sealed record RequestData(HttpRequestMessage Request, Guid LoggingRequestId);

    sealed record ResponseData(HttpResponseMessage? Response, Guid LoggingRequestId, TaskStatus RequestTaskStatus);

    sealed record Hosting(HttpContext httpContext);

    const int Rounds = 15;
    const int Each = 20_000;

    static readonly byte[] Answer = Encoding.UTF8.GetBytes("""{"id":"c1","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}]}""");

    static readonly byte[] QuestionBytes = Encoding.UTF8.GetBytes(RuntimeTest.Question);

    readonly OutboundObserver _outbound = new();
    readonly InboundObserver _inbound = new();
    readonly DefaultHttpContext _http = new();
    readonly IHttpResponseBodyFeature _body;

    public Inline()
    {
        _body = _http.Features.Get<IHttpResponseBodyFeature>()!;
        _http.Request.Headers["X-User-Id"] = "user-7";
        _http.Request.Headers.Cookie = "theme=dark; cortad_visit=0f0e0d0c-aaaa";
        _http.Request.QueryString = new("?chatId=conv-123456");
    }

    /// <summary>A request served with no model call: the hosting events and what the observer does on each.</summary>
    public (Action With, Action Bare) Incoming() => (() => Serve(true), () => Serve(false));

    /// <summary>
    /// The end of a request that called a model: its facts copied and the turn handed on. Needs Deming
    /// off, so the turn is given back instead of queued for a thread that would send it.
    /// </summary>
    public (Action With, Action Bare) EndOfARequestThatCalledAModel() => (() => Ended(true), () => Ended(false));

    /// <summary>A request the app makes that is not a model call, outside any turn.</summary>
    public (Action With, Action Bare) OutsideATurn() => (() => Get(true), () => Get(false));

    /// <summary>The same made while a turn is open.</summary>
    public (Action With, Action Bare) AsAStep(Turn turn) => (() => Step(turn, true), () => Step(turn, false));

    /// <summary>A model call: both events, the request serialized and the response read through what Cortad put in their place.</summary>
    public (Action With, Action Bare) ModelCall() => (() => Model(true), () => Model(false));

    public static (double Added, double With, double Bare) Cost((Action With, Action Bare) path)
    {
        var with = new double[Rounds];
        var bare = new double[Rounds];
        for (var i = 0; i < 2000; i++)
        {
            path.With();
            path.Bare();
        }
        for (var round = 0; round < Rounds; round++)
        {
            bare[round] = Time(path.Bare);
            with[round] = Time(path.With);
        }
        return (Median(with) - Median(bare), Median(with), Median(bare));
    }

    void Serve(bool watched)
    {
        _http.Features.Set(_body);
        if (!watched) return;
        var hosting = new Hosting(_http);
        _inbound.OnNext(new("Microsoft.AspNetCore.Hosting.BeginRequest", hosting));
        _inbound.OnNext(new("Microsoft.AspNetCore.Hosting.EndRequest", hosting));
    }

    void Ended(bool watched)
    {
        var turn = new Turn();
        var call = new Call("api.openai.com", "/v1/chat/completions") { Status = 200, Type = "application/json" };
        turn.Begin(call);
        call.KeepSent(QuestionBytes);
        turn.Body.Add(QuestionBytes, Turn.MostBody);
        call.Done = true;
        turn.CallEnded();
        if (!watched)
        {
            turn.Release();
            return;
        }
        Ambient.Current = turn;
        _inbound.OnNext(new("Microsoft.AspNetCore.Hosting.EndRequest", new Hosting(_http)));
    }

    void Get(bool watched)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "https://search.local/q");
        using var response = new HttpResponseMessage { RequestMessage = request };
        Exchange(request, response, watched);
    }

    void Step(Turn turn, bool watched)
    {
        Ambient.Current = turn;
        Get(watched);
        if (turn.Steps.Count >= 150) lock (turn.Gate) turn.Steps.Clear();
    }

    void Model(bool watched)
    {
        var turn = new Turn();
        Ambient.Current = turn;
        using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.openai.com/v1/chat/completions")
        {
            Content = new StringContent(RuntimeTest.Question, Encoding.UTF8, "application/json"),
        };
        using var response = new HttpResponseMessage { Content = new ByteArrayContent(Answer), RequestMessage = request };
        Exchange(request, response, watched);
        turn.Release();
    }

    void Exchange(HttpRequestMessage request, HttpResponseMessage response, bool watched)
    {
        var id = Guid.NewGuid();
        var sending = new RequestData(request, id);
        var answered = new ResponseData(response, id, TaskStatus.RanToCompletion);
        if (watched) _outbound.OnNext(new("System.Net.Http.Request", sending));
        request.Content?.CopyTo(Stream.Null, null, default);
        if (watched) _outbound.OnNext(new("System.Net.Http.Response", answered));
        response.Content.ReadAsStream().CopyTo(Stream.Null);
    }

    static double Time(Action path)
    {
        var start = Stopwatch.GetTimestamp();
        for (var i = 0; i < Each; i++) path();
        return Stopwatch.GetElapsedTime(start).TotalNanoseconds / Each;
    }

    static double Median(double[] values)
    {
        var sorted = values.Order().ToArray();
        return sorted[sorted.Length / 2];
    }
}
