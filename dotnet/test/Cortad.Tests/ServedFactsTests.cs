using System.Net;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Cortad.Tests;

public class ServedFactsTests : RuntimeTest
{
    [Fact]
    public async Task AQueryKeyGivenTwiceIsReadAtItsFirstValueAndAVisitCookieStandsInForABadHeader()
    {
        await using var app = Apps.Build();
        app.MapGet("/chat", async () =>
        {
            await Chat(new HttpClient(), Model.Url);
            return "ok";
        });
        await app.StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, app.Urls.First() + "/chat?chatId=first&chatId=second");
        request.Headers.Add("X-User-Id", "user-1");
        request.Headers.Add("X-Cortad-Visit", "NOT A VISIT");
        request.Headers.Add("Cookie", "theme=dark; cortad_visit=1111bbbb.w.p");
        request.Headers.Add("Sec-Fetch-Site", "same-site");
        request.Content = new StringContent("");
        request.Content.Headers.TryAddWithoutValidation("Content-Language", "x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc");
        using var response = await new HttpClient().SendAsync(request);

        var turn = Assert.Single(await Sink.Wait(1));

        Assert.Equal(Digest("user", "user-1"), turn.GetProperty("user").GetString());
        Assert.Equal(Digest("conversation", "first"), turn.GetProperty("conversation").GetString());
        Assert.Equal("01937c4e-7b3c-7d4e-9f00-123456789abc", turn.GetProperty("visit").GetString());
    }

    [Fact]
    public async Task AnOutboundPostToAGrpcPathIsAStepAndNotAModelCall()
    {
        await using var app = Apps.Build();
        app.MapGet("/", async () =>
        {
            await Chat(new HttpClient(), Model.Url);
            using var grpc = await new HttpClient().PostAsync(Model.Url + "/google.cloud.aiplatform.v1.PredictionService/GenerateContent", new ByteArrayContent([0, 0, 0, 0, 0]));
            return "ok";
        });
        await app.StartAsync();
        await new HttpClient().GetStringAsync(app.Urls.First());

        var turn = Assert.Single(await Sink.Wait(1));

        Assert.Single(turn.GetProperty("calls").EnumerateArray());
        var step = Assert.Single(turn.GetProperty("steps").EnumerateArray());
        Assert.Equal(("POST", "/google.cloud.aiplatform.v1.PredictionService/GenerateContent"), (step.GetProperty("method").GetString(), step.GetProperty("path").GetString()));
    }
}
