using System.Net;
using System.Net.Sockets;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;

namespace Cortad.Tests;

public class RequestTests : RuntimeTest
{
    [Fact]
    public async Task TheUserTheAppsOwnAuthenticationSignedInIsThePersonAheadOfTheGatewaysHeader()
    {
        await using var app = Apps.Build();
        app.Use(async (http, next) =>
        {
            http.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, "member-42")], "cookies"));
            await next(http);
        });
        app.MapGet("/", async () => await Chat(new HttpClient(), Model.Url));
        await app.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, app.Urls.First());
        request.Headers.Add("X-User-Id", "header-user");
        using var response = await new HttpClient().SendAsync(request);

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.Equal((Digest("user", "member-42"), "request"), (turn.GetProperty("user").GetString(), turn.GetProperty("user_source").GetString()));
    }

    [Fact]
    public async Task ASignedInUserWithOnlyANameIsNoOne()
    {
        await using var app = Apps.Build();
        app.Use(async (http, next) =>
        {
            http.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Name, "Sam")], "cookies"));
            await next(http);
        });
        app.MapGet("/", async () => await Chat(new HttpClient(), Model.Url));
        await app.StartAsync();
        using var response = await new HttpClient().GetAsync(app.Urls.First());

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.False(turn.TryGetProperty("user", out _));
    }

    [Fact]
    public async Task NothingAClientSendsNamesAPersonUnlessTheAppNamesItsHeader()
    {
        Environment.SetEnvironmentVariable("CORTAD_USER_HEADER", null);
        await using var app = Apps.Build();
        app.MapPost("/", async (HttpContext http) =>
        {
            using var copy = new MemoryStream();
            await http.Request.Body.CopyToAsync(copy);
            return await Chat(new HttpClient(), Model.Url);
        });
        await app.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Post, app.Urls.First())
        {
            Content = new StringContent("""{"userId":"body-user","user":"ana","conversationId":"conv-1"}""", Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("X-User-Id", "header-user");
        request.Headers.Add("Authorization", "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0b2tlbi11c2VyIn0.sig");
        request.Headers.Add("Cookie", "sid=abcdefgh12; connect.sid=s%3Aopaque-session-value");
        using var response = await new HttpClient().SendAsync(request);

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.False(turn.TryGetProperty("user", out _));
        Assert.Equal(Digest("conversation", "conv-1"), turn.GetProperty("conversation").GetString());
    }

    [Fact]
    public async Task TheUserHeaderSentTwiceNamesNoOne()
    {
        await using var app = Apps.Build();
        app.MapGet("/chat", async () => await Chat(new HttpClient(), Model.Url));
        await app.StartAsync();
        // HttpClient folds repeated values into one line, so the request is written by hand.
        var url = new Uri(app.Urls.First());
        using var tcp = new TcpClient();
        await tcp.ConnectAsync(url.Host, url.Port);
        var stream = tcp.GetStream();
        await stream.WriteAsync(Encoding.ASCII.GetBytes(
            $"GET /chat?conversationId=conv-12345 HTTP/1.1\r\nHost: {url.Authority}\r\nX-User-Id: client-user\r\nX-User-Id: gateway-user\r\nConnection: close\r\n\r\n"));
        await new StreamReader(stream).ReadToEndAsync();

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.False(turn.TryGetProperty("user", out _));
        Assert.Equal(Digest("conversation", "conv-12345"), turn.GetProperty("conversation").GetString());
    }

    [Fact]
    public async Task AHandledRequestIsOneTurnWithWhoAskedAndWhatTheyReceived()
    {
        await using var app = Apps.Build();
        app.MapPost("/api/ask", async (HttpContext http) =>
        {
            using var input = await JsonDocument.ParseAsync(http.Request.Body);
            var message = input.RootElement.GetProperty("message").GetString();
            using (var search = await new HttpClient().GetAsync(Model.Url + "/search?q=claim")) { }
            var body = Question.Replace("Is my claim open?", message);
            var answer = JsonDocument.Parse(await Chat(new HttpClient(), Model.Url, body));
            http.Response.ContentType = "text/plain; charset=utf-8";
            await http.Response.WriteAsync(answer.RootElement.GetProperty("choices")[0].GetProperty("message").GetProperty("content").GetString()!);
        });
        await app.StartAsync();

        using var request = new HttpRequestMessage(HttpMethod.Post, app.Urls.First() + "/api/ask")
        {
            Content = new StringContent("""{"conversationId":"conv-12345","message":"Is my claim open? Write to ana@example.com"}""", Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("X-User-Id", "user-7");
        request.Headers.Add("Cookie", "cortad_visit=0f0e0d0c-aaaa");
        using var response = await new HttpClient().SendAsync(request);
        Assert.Equal("Your claim is open.", await response.Content.ReadAsStringAsync());

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.Equal(Digest("user", "user-7"), turn.GetProperty("user").GetString());
        Assert.Equal("header", turn.GetProperty("user_source").GetString());
        Assert.Equal(Digest("conversation", "conv-12345"), turn.GetProperty("conversation").GetString());
        Assert.Equal("request", turn.GetProperty("conversation_source").GetString());
        Assert.Equal("0f0e0d0c-aaaa", turn.GetProperty("visit").GetString());
        Assert.Equal(200, turn.GetProperty("status").GetInt32());
        Assert.False(turn.TryGetProperty("aborted", out _));
        Assert.False(turn.TryGetProperty("error", out _));
        var delivered = turn.GetProperty("delivered");
        Assert.Equal("Your claim is open.", delivered.GetProperty("text").GetString());
        Assert.StartsWith("text/plain", delivered.GetProperty("type").GetString());
        var step = Assert.Single(turn.GetProperty("steps").EnumerateArray());
        Assert.Equal(("GET", "/search", 200), (step.GetProperty("method").GetString(), step.GetProperty("path").GetString(), step.GetProperty("status").GetInt32()));
        var call = Assert.Single(turn.GetProperty("calls").EnumerateArray());
        Assert.Equal("/v1/chat/completions", call.GetProperty("path").GetString());
        Assert.Equal(200, call.GetProperty("status").GetInt32());
        Assert.StartsWith("application/json", call.GetProperty("type").GetString());
        Assert.True(call.GetProperty("end").GetInt64() >= call.GetProperty("start").GetInt64());
        var sent = call.GetProperty("sent").GetString()!;
        Assert.Contains("[redacted:email]", sent);
        Assert.DoesNotContain("ana@example.com", sent);
        Assert.Contains("\"role\":\"system\"", sent);
        Assert.Contains("\"content\":\"Your claim is open.\"", call.GetProperty("got").GetString());
        Assert.Contains("\"id\":\"c1\"", call.GetProperty("got").GetString());
    }

    [Fact]
    public async Task ACallOnAModelsPathThatIsNoModelsIsAStepAndItsBodyStaysWithEveryPathMasked()
    {
        await using var app = Apps.Build();
        app.MapGet("/{ask}", async (string ask) =>
        {
            using (await new HttpClient().PostAsync(Model.Url + "/api/v10/channels/1234/messages", new StringContent("""{"content":"Your order shipped, Ana."}""", Encoding.UTF8, "application/json"))) { }
            using (await new HttpClient().GetAsync(Model.Url + "/bot123456:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawq/getMe")) { }
            if (ask == "ask") await Chat(new HttpClient(), Model.Url, Question);
            return "ok";
        });
        await app.StartAsync();
        foreach (var path in new[] { "/notify", "/ask" }) using (await new HttpClient().GetAsync(app.Urls.First() + path)) { }

        var turn = Assert.Single(await Sink.Wait(1));
        await Task.Delay(50);
        Assert.Single(Sink.Turns());
        Assert.Equal(
            [("GET", "/bot123456:[redacted:token]/getMe"), ("POST", "/api/v10/channels/1234/messages")],
            turn.GetProperty("steps").EnumerateArray().Select(s => (s.GetProperty("method").GetString(), s.GetProperty("path").GetString())));
        Assert.Equal("/v1/chat/completions", Assert.Single(turn.GetProperty("calls").EnumerateArray()).GetProperty("path").GetString());
        Assert.DoesNotContain("Ana", turn.GetRawText());
    }

    [Fact]
    public async Task ACallMadeAnywhereInTheRequestsFlowBelongsToIt()
    {
        await using var app = Apps.Build();
        app.MapGet("/", async () =>
        {
            var client = new HttpClient();
            await Chat(client, Model.Url);
            await Task.Yield();
            await Task.Run(() => Chat(client, Model.Url));
            await Task.WhenAll(Chat(client, Model.Url), Chat(client, Model.Url));
            return "ok";
        });
        await app.StartAsync();
        for (var i = 0; i < 2; i++) await new HttpClient().GetStringAsync(app.Urls.First());

        var turns = await Sink.Wait(2);
        Assert.All(turns, t => Assert.Equal(4, t.GetProperty("calls").GetArrayLength()));
        Assert.NotEqual(turns[0].GetProperty("id").GetString(), turns[1].GetProperty("id").GetString());
    }

    [Fact]
    public async Task TheTurnOfARequestFlowsIntoItsHandlerAndNowhereElse()
    {
        var seen = new List<Turn?>();
        await using var app = Apps.Build();
        app.MapGet("/", async () =>
        {
            seen.Add(Ambient.Current);
            await Task.Delay(5);
            seen.Add(Ambient.Current);
            await Task.Run(() => seen.Add(Ambient.Current));
            await Task.Delay(5).ConfigureAwait(false);
            seen.Add(Ambient.Current);
            return "ok";
        });
        await app.StartAsync();
        await new HttpClient().GetStringAsync(app.Urls.First());

        Assert.NotNull(seen[0]);
        Assert.All(seen, turn => Assert.Same(seen[0], turn));
        Assert.Null(Ambient.Current);
    }

    [Fact]
    public async Task ManyRequestsAtOnceAreEachTheirOwnTurn()
    {
        await using var app = Apps.Build();
        app.MapGet("/", async (string n) =>
        {
            await Chat(new HttpClient(), Model.Url, Question.Replace("Is my claim open?", n));
            return "ok";
        });
        await app.StartAsync();
        var client = new HttpClient();
        await Task.WhenAll(Enumerable.Range(0, 50).Select(i => client.GetStringAsync($"{app.Urls.First()}?n={i}")));

        var turns = await Sink.Wait(50);
        Assert.Equal(50, turns.Select(t => t.GetProperty("id").GetString()).Distinct().Count());
        Assert.All(turns, t => Assert.Single(t.GetProperty("calls").EnumerateArray()));
        var asked = turns.Select(t => t.GetProperty("calls")[0].GetProperty("sent").GetString()!).Distinct().Count();
        Assert.Equal(50, asked);
    }

    [Fact]
    public async Task AHandlerThatThrowsFailsAsItDidAndItsTurnSaysSo()
    {
        await using var app = Apps.Build();
        app.MapGet("/", async () =>
        {
            await Chat(new HttpClient(), Model.Url);
            throw new InvalidOperationException("the app's own bug");
        });
        await app.StartAsync();
        using var response = await new HttpClient().GetAsync(app.Urls.First());

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        var turn = Assert.Single(await Sink.Wait(1));
        Assert.Equal("InvalidOperationException", turn.GetProperty("error").GetProperty("name").GetString());
        Assert.Equal(500, turn.GetProperty("status").GetInt32());
    }

    [Fact]
    public async Task AClientThatLeavesMakesItsTurnAborted()
    {
        var called = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var app = Apps.Build();
        app.MapGet("/", async (HttpContext http) =>
        {
            await Chat(new HttpClient(), Model.Url);
            called.SetResult();
            await Task.Delay(Timeout.Infinite, http.RequestAborted).ContinueWith(_ => { });
        });
        await app.StartAsync();
        using var leaves = new CancellationTokenSource();
        var request = new HttpClient().GetAsync(app.Urls.First(), leaves.Token);
        await called.Task;
        await leaves.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => request);

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.True(turn.GetProperty("aborted").GetBoolean());
    }

    [Fact]
    public async Task StartedAfterTheServerAndTheClientAreUpItStillSeesEveryRequestFromThen()
    {
        Watching.End();
        var client = new HttpClient();
        await using var app = Apps.Build();
        app.MapGet("/", async () =>
        {
            await Chat(client, Model.Url);
            return "ok";
        });
        await app.StartAsync();
        await client.GetStringAsync(app.Urls.First());
        Assert.Empty(Sink.Turns());

        Deming.Start();
        await client.GetStringAsync(app.Urls.First());

        Assert.Single(await Sink.Wait(1));
    }

    [Fact]
    public async Task ARequestThatCallsNoModelIsLetGo()
    {
        await using var app = Apps.Build();
        app.MapGet("/", () => "plain");
        await app.StartAsync();
        await new HttpClient().GetStringAsync(app.Urls.First());
        await Task.Delay(50);

        Assert.Empty(Sink.Turns());
        Assert.Equal(0, ByteBuffer.Held);
    }

    [Fact]
    public async Task ARequestOverHttp2IsOneTurnToo()
    {
        await using var app = Apps.Build(HttpProtocols.Http2);
        app.MapPost("/chat", async (HttpContext http) =>
        {
            using var input = await JsonDocument.ParseAsync(http.Request.Body);
            await Chat(new HttpClient(), Model.Url);
            await http.Response.WriteAsync("Your claim is open.");
        });
        await app.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Post, app.Urls.First() + "/chat")
        {
            Version = HttpVersion.Version20,
            VersionPolicy = HttpVersionPolicy.RequestVersionExact,
            Content = new StringContent("""{"threadId":"thread-h2-0001"}""", Encoding.UTF8, "application/json"),
        };
        using var response = await new HttpClient().SendAsync(request);

        Assert.Equal(HttpVersion.Version20, response.Version);
        var turn = Assert.Single(await Sink.Wait(1));
        Assert.Equal(Digest("conversation", "thread-h2-0001"), turn.GetProperty("conversation").GetString());
        Assert.Equal("Your claim is open.", turn.GetProperty("delivered").GetProperty("text").GetString());
    }
}
