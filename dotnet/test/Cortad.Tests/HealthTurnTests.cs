using System.Net.WebSockets;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Cortad.Tests;

public class HealthTurnTests : RuntimeTest
{
    const string Asked = """{"model":"gpt-test","messages":[{"role":"user","content":"Hi, my name is Ana Ruiz, MRN: 12345678."}],"metadata":{"patient_name":"Ana Ruiz","mrn":12345678}}""";
    const string Misspelled = "cortad: CORTAD_MASK is set but is not \"health\", so health masking is on anyway. Set it to health to silence this, or unset it to turn masking off.";
    const string Outside = "cortad: hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.";
    const string Late = "cortad: hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.";
    const string Limits = "cortad: hide holds at most 100 phrases of 200 characters; the rest are not masked.";

    [Theory]
    [InlineData("health")]
    [InlineData(" Helth ")]
    public async Task WithHealthOnTheTurnIsMarkedAndNamesNumbersAndHiddenWordsNeverLeave(string mask)
    {
        var (turn, said) = await Ask(mask);
        var sent = Sent(turn);

        Assert.Equal("health", turn.GetProperty("mask").GetString());
        Assert.Equal("""{"first_name":"[redacted:name]","plan":"care"}""", turn.GetProperty("properties").GetRawText());
        Assert.Equal("Hi, my name is [redacted:name], MRN: [redacted:mrn].", sent.GetProperty("messages")[0].GetProperty("content").GetString());
        Assert.Equal("""{"patient_name":"[redacted:name]","mrn":"[redacted:mrn]"}""", sent.GetProperty("metadata").GetRawText());
        Assert.DoesNotMatch(@"Ruiz|Ana\b", turn.GetRawText());
        Assert.Equal(mask == "health" ? 0 : 1, Count(said, Misspelled));
    }

    [Fact]
    public async Task WithHealthOffHiddenWordsStillNeverLeaveAndTheTurnIsUnmarked()
    {
        var (turn, said) = await Ask(null);
        var sent = Sent(turn);

        Assert.False(turn.TryGetProperty("mask", out _));
        Assert.Equal("""{"first_name":"[redacted:hidden]","plan":"care"}""", turn.GetProperty("properties").GetRawText());
        Assert.Equal("Hi, my name is [redacted:hidden], MRN: 12345678.", sent.GetProperty("messages")[0].GetProperty("content").GetString());
        Assert.Equal("""{"patient_name":"[redacted:hidden]","mrn":12345678}""", sent.GetProperty("metadata").GetRawText());
        Assert.DoesNotMatch(@"Ruiz|Ana\b", turn.GetRawText());
        Assert.DoesNotContain("CORTAD_MASK", said);
    }

    [Fact]
    public void OutsideARequestHideWarnsOnceWhileDemingIsOnAndStaysQuietWithoutAKey()
    {
        var key = Environment.GetEnvironmentVariable("CORTAD_API_KEY");
        var quiet = Said(() =>
        {
            Environment.SetEnvironmentVariable("CORTAD_API_KEY", null);
            Runtime.Reset();
            Deming.Hide("Ana Ruiz");
        });
        var said = Said(() =>
        {
            Environment.SetEnvironmentVariable("CORTAD_API_KEY", key);
            Runtime.Reset();
            Deming.Hide("Ana Ruiz");
            Deming.Hide("Ana Ruiz");
            Deming.Hide(null!);
        });

        Assert.DoesNotContain("hide was called", quiet);
        Assert.Equal(1, Count(said, Outside));
    }

    [Fact]
    public void HideAfterTheRequestsTurnEndedOrPastItsLimitsWarnsOnceForEach()
    {
        var ended = new Turn();
        ended.Close();
        var said = Said(() =>
        {
            Ambient.Current = ended;
            Deming.Hide("Ana Ruiz");
            Deming.Hide("Ana Ruiz");
            Ambient.Current = new Turn();
            Deming.Hide([.. Enumerable.Range(0, 101).Select(i => "name" + i)]);
            Deming.Hide(new string('a', 201));
            Ambient.Current = null;
        });

        Assert.Equal(1, Count(said, Late));
        Assert.Equal(1, Count(said, Limits));
        Assert.Equal(0, Count(said, Outside));
    }

    [Fact]
    public async Task ACallOnASocketTheRequestBecameKeepsWordsHiddenAfterTheUpgrade()
    {
        string said = "";
        var turns = await Served(async app =>
        {
            app.UseWebSockets();
            app.Map("/chat", async (HttpContext http) =>
            {
                using var socket = await http.WebSockets.AcceptWebSocketAsync();
                var buffer = new byte[256];
                while ((await socket.ReceiveAsync(buffer, default)).MessageType != WebSocketMessageType.Close)
                {
                    Deming.Hide("Ana Ruiz");
                    await Chat(new HttpClient(), Model.Url, Asked);
                    await socket.SendAsync("ok"u8.ToArray(), WebSocketMessageType.Text, true, default);
                }
            });
            await app.StartAsync();
            using var client = new ClientWebSocket();
            await client.ConnectAsync(new Uri(app.Urls.First().Replace("http", "ws") + "/chat"), default);
            await client.SendAsync("hello"u8.ToArray(), WebSocketMessageType.Text, true, default);
            await client.ReceiveAsync(new byte[16], default);
        }, s => said = s);

        Assert.DoesNotMatch(@"Ruiz|Ana\b", turns.GetRawText());
        Assert.DoesNotContain("hide was called", said);
    }

    [Fact]
    public async Task ACallAfterTheRequestEndedKeepsTheWordsHiddenBeforeIt()
    {
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Task? stray = null;
        var turns = await Served(async app =>
        {
            app.MapGet("/", () =>
            {
                Deming.Hide("Ana Ruiz");
                stray = Task.Run(async () =>
                {
                    await done.Task;
                    await Chat(new HttpClient(), Model.Url, Asked);
                });
                return "ok";
            });
            await app.StartAsync();
            await new HttpClient().GetStringAsync(app.Urls.First());
            done.SetResult();
            await stray!;
        }, _ => { });

        Assert.DoesNotMatch(@"Ruiz|Ana\b", turns.GetRawText());
    }

    async Task<(JsonElement Turn, string Said)> Ask(string? mask)
    {
        Environment.SetEnvironmentVariable("CORTAD_MASK", mask);
        var said = "";
        var turn = await Served(async app =>
        {
            app.MapGet("/", async () =>
            {
                Deming.Identify("patient-7", new Dictionary<string, object?> { ["first_name"] = "Ana", ["plan"] = "care" });
                Deming.Hide("Ana Ruiz", "  ", null);
                await Chat(new HttpClient(), Model.Url, Asked);
                return "Ruiz, your results are in.";
            });
            await app.StartAsync();
            await new HttpClient().GetStringAsync(app.Urls.First());
        }, s => said = s);
        return (turn, said);
    }

    // Runs an app on a runtime started afresh, and gives the one turn it sent and what Cortad said on stderr meanwhile.
    async Task<JsonElement> Served(Func<WebApplication, Task> run, Action<string> said)
    {
        var stderr = Console.Error;
        var writer = new StringWriter();
        Console.SetError(writer);
        try
        {
            Runtime.Reset();
            await using var app = Apps.Build();
            await run(app);
            return Assert.Single(await Sink.Wait(1));
        }
        finally
        {
            Console.SetError(stderr);
            said(writer.ToString());
        }
    }

    static int Count(string said, string line) => Regex.Matches(said, Regex.Escape(line)).Count;

    static string Said(Action act)
    {
        var stderr = Console.Error;
        var writer = new StringWriter();
        Console.SetError(writer);
        try
        {
            act();
        }
        finally
        {
            Console.SetError(stderr);
        }
        return writer.ToString();
    }

    static JsonElement Sent(JsonElement turn) =>
        JsonDocument.Parse(turn.GetProperty("calls")[0].GetProperty("sent").GetString()!).RootElement;
}
