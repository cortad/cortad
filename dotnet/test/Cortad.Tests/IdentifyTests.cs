using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Cortad.Tests;

public class IdentifyTests : RuntimeTest
{
    [Fact]
    public async Task TheAppNamesWhoAskedAndWhichConversationAndTheirTraitsRideOnTheirTurns()
    {
        await using var app = Apps.Build();
        app.MapGet("/", async (HttpContext http) =>
        {
            Deming.Identify("user-42", new Dictionary<string, object?> { ["plan"] = "pro", ["seats"] = 12, ["beta"] = true, ["contact"] = "ana@example.com" });
            Deming.Conversation("conv-from-app");
            await Chat(new HttpClient(), Model.Url, """{"model":"gpt-test","messages":[{"role":"user","content":"I am ana@example.com"}]}""");
            return "ok";
        });
        await app.StartAsync();
        await new HttpClient().GetStringAsync(app.Urls.First());

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.Equal(Digest("user", "user-42"), turn.GetProperty("user").GetString());
        Assert.Equal("app", turn.GetProperty("user_source").GetString());
        Assert.Equal(Digest("conversation", "conv-from-app"), turn.GetProperty("conversation").GetString());
        Assert.Equal("app", turn.GetProperty("conversation_source").GetString());
        var traits = turn.GetProperty("traits");
        Assert.Equal("pro", traits.GetProperty("plan").GetString());
        Assert.Equal(12, traits.GetProperty("seats").GetInt32());
        Assert.True(traits.GetProperty("beta").GetBoolean());
        Assert.Equal("ana@example.com", traits.GetProperty("contact").GetString());
        Assert.False(turn.TryGetProperty("properties", out _));
        Assert.DoesNotContain("ana@example.com", turn.GetProperty("calls")[0].GetProperty("sent").GetString());
    }

    [Fact]
    public async Task EachCaseInTestFixturesTraitsJsonLeavesAsGiven()
    {
        using var fixture = JsonDocument.Parse(File.ReadAllText(PathsTests.Fixture("traits.json")));
        // The runtime has no properties of its own, so the cases that give some are Node's and Python's.
        var cases = fixture.RootElement.EnumerateArray().Where(c => !c.TryGetProperty("properties", out _)).ToList();
        await using var app = Apps.Build();
        app.MapGet("/{i:int}", async (int i) =>
        {
            foreach (var given in cases[i].GetProperty("identify").EnumerateArray()) Deming.Identify("fixture-" + i, Given(given));
            await Chat(new HttpClient(), Model.Url);
            return "ok";
        });
        await app.StartAsync();

        for (var i = 0; i < cases.Count; i++)
        {
            await new HttpClient().GetStringAsync(app.Urls.First() + "/" + i);
            var turn = (await Sink.Wait(i + 1))[i];
            Assert.True(JsonElement.DeepEquals(cases[i].GetProperty("traits"), turn.GetProperty("traits")), $"{cases[i].GetProperty("case")}: {turn.GetProperty("traits")}");
        }
        Assert.True(cases.Count >= 3);
    }

    // The fixture's traits as an app would hand them over: numbers and booleans as .NET's own.
    static Dictionary<string, object?> Given(JsonElement traits) =>
        traits.EnumerateObject().ToDictionary(t => t.Name, t => t.Value.ValueKind switch
        {
            JsonValueKind.String => t.Value.GetString(),
            JsonValueKind.Number => t.Value.GetInt64(),
            JsonValueKind.True or JsonValueKind.False => t.Value.GetBoolean(),
            _ => (object?)null,
        });

    [Fact]
    public async Task TheAppsWordBeatsWhatTheRequestCarries()
    {
        await using var app = Apps.Build();
        app.MapGet("/", async () =>
        {
            Deming.Identify("signed-in-user");
            await Chat(new HttpClient(), Model.Url);
            return "ok";
        });
        await app.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, app.Urls.First());
        request.Headers.Add("X-User-Id", "header-user");
        using var response = await new HttpClient().SendAsync(request);

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.Equal("app", turn.GetProperty("user_source").GetString());
        Assert.Equal(Digest("user", "signed-in-user"), turn.GetProperty("user").GetString());
    }

    [Fact]
    public void OutsideAnyRequestIdentifyAndConversationDoNothingAndDoNotThrow()
    {
        Deming.Identify("someone", new Dictionary<string, object?> { ["plan"] = "free" });
        Deming.Identify("", null);
        Deming.Conversation("nowhere");

        Assert.Null(Ambient.Current);
    }

    [Fact]
    public async Task AModelCallOutsideAnyRequestCarriesNoOneUntilTheAppSaysWho()
    {
        await Chat(new HttpClient(), Model.Url);

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.False(turn.TryGetProperty("user", out _));
        Assert.False(turn.TryGetProperty("conversation", out _));
    }
}
