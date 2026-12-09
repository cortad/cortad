using System.Security.Cryptography;
using System.Text;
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
            await Chat(new HttpClient(), Model.Url);
            return "ok";
        });
        await app.StartAsync();
        await new HttpClient().GetStringAsync(app.Urls.First());

        var turn = Assert.Single(await Sink.Wait(1));
        Assert.Equal(Convert.ToHexString(SHA256.HashData("cortad:user:user-42"u8)).ToLowerInvariant(), turn.GetProperty("user").GetString());
        Assert.Equal("app", turn.GetProperty("user_source").GetString());
        Assert.Equal("conv-from-app", turn.GetProperty("conversation").GetString());
        Assert.Equal("app", turn.GetProperty("conversation_source").GetString());
        var traits = turn.GetProperty("properties");
        Assert.Equal("pro", traits.GetProperty("plan").GetString());
        Assert.Equal(12, traits.GetProperty("seats").GetInt32());
        Assert.True(traits.GetProperty("beta").GetBoolean());
        Assert.Equal("[redacted:email]", traits.GetProperty("contact").GetString());
    }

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
        Assert.Equal(Convert.ToHexString(SHA256.HashData("cortad:user:signed-in-user"u8)).ToLowerInvariant(), turn.GetProperty("user").GetString());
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
