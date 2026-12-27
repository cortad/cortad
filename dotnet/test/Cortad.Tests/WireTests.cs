using System.Net;
using System.Text;
using System.Text.Json;

namespace Cortad.Tests;

public class WireTests : RuntimeTest
{
    [Fact]
    public async Task WithoutAKeyNothingIsKeptOrSent()
    {
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", "");
        var answer = await Chat(new HttpClient(), Model.Url);
        await Task.Delay(50);

        Assert.Contains("Your claim is open.", answer);
        Assert.Null(Runtime.Wire);
        Assert.Equal(0, ByteBuffer.Held);
        Assert.Equal(0, Sink.Posts);
    }

    [Fact]
    public async Task AKeySetAfterStartTurnsDemingOn()
    {
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", "");
        await Chat(new HttpClient(), Model.Url);
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", Sink.Key);
        await Task.Delay(1100);
        await Chat(new HttpClient(), Model.Url);

        Assert.Single(await Sink.Wait(1));
    }

    [Fact]
    public async Task ARefusedKeyTurnsDemingOffAndSaysSoOnce()
    {
        Sink.Status = (int)HttpStatusCode.Unauthorized;
        var said = new StringWriter();
        var stderr = Console.Error;
        Console.SetError(said);
        try
        {
            for (var i = 0; i < 3; i++)
            {
                await Chat(new HttpClient(), Model.Url);
                await Task.Delay(60);
            }
        }
        finally
        {
            Console.SetError(stderr);
        }

        Assert.Equal(1, said.ToString().Split("refused").Length - 1);
        Assert.False(Runtime.On);
    }

    [Theory]
    [InlineData("sk-not-cortad-0123456789", "")]
    [InlineData(Sink.Key, "https://example.com")]
    [InlineData(Sink.Key, "http://cortad.com")]
    [InlineData(Sink.Key, "https://cortad.com.evil.test")]
    public void AKeyThatIsNotCortadsOrAnAddressThatIsNotCortadStaysOff(string key, string url)
    {
        Runtime.Reset();
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", key);
        Environment.SetEnvironmentVariable("CORTAD_URL", url);

        Assert.False(Runtime.On);
    }

    [Theory]
    [InlineData("https://cortad.com", "https://cortad.com/api")]
    [InlineData("https://eu.cortad.com", "https://eu.cortad.com/api")]
    [InlineData("http://localhost:4420", "http://localhost:4420/api")]
    [InlineData("http://127.0.0.1:9", "http://127.0.0.1:9/api")]
    [InlineData("http://[::1]:9", "http://[::1]:9/api")]
    [InlineData("ftp://localhost", null)]
    [InlineData("not a url", null)]
    public void TheAddressIsCortadOrThisMachineAndNothingElse(string url, string? api) =>
        Assert.Equal(api, Settings.ApiOf(url));

    [Fact]
    public async Task DisabledStaysOff()
    {
        Environment.SetEnvironmentVariable("CORTAD_DISABLED", "1");
        try
        {
            await Chat(new HttpClient(), Model.Url);
            await Task.Delay(50);
            Assert.Equal(0, Sink.Posts);
        }
        finally
        {
            Environment.SetEnvironmentVariable("CORTAD_DISABLED", null);
        }
    }

    [Fact]
    public async Task AnOutageIsRetriedAndTheTurnArrivesWhole()
    {
        Sink.Failing = 2;
        await Chat(new HttpClient(), Model.Url);

        var call = Assert.Single(Assert.Single(await Sink.Wait(1)).GetProperty("calls").EnumerateArray());
        Assert.True(Sink.Posts >= 1);
        Assert.Contains("Is my claim open?", call.GetProperty("sent").GetString());
        Assert.Contains("Your claim is open.", call.GetProperty("got").GetString());
    }

    [Fact]
    public async Task ManyTurnsGoInBatchesOfFiftyAtMost()
    {
        var client = new HttpClient();
        for (var i = 0; i < 120; i++) await Chat(client, Model.Url);

        var turns = await Sink.Wait(120);
        Assert.Equal(120, turns.Select(t => t.GetProperty("id").GetString()).Distinct().Count());
        Assert.All(Sink.Batches, b => Assert.InRange(b.RootElement.GetProperty("raw").GetArrayLength(), 1, 50));
        var first = Sink.Batches.First().RootElement;
        Assert.StartsWith("cortad-dotnet/", first.GetProperty("sdk").GetString());
        Assert.Equal(0, first.GetProperty("turns").GetArrayLength());
        Assert.Equal(0, first.GetProperty("signals").GetArrayLength());
        Assert.Equal(0, first.GetProperty("dropped").GetInt32());
    }

    [Fact]
    public async Task AFaultInsideCortadTurnsThatPartOffWithOneWarningAndTheAppGoesOn()
    {
        var said = new StringWriter();
        var stderr = Console.Error;
        Console.SetError(said);
        try
        {
            var observer = new OutboundObserver();
            for (var i = 0; i < 2; i++) observer.OnNext(new("System.Net.Http.Request", new Broken()));
        }
        finally
        {
            Console.SetError(stderr);
        }
        var answer = await Chat(new HttpClient(), Model.Url);
        await Task.Delay(50);

        Assert.True(Watching.Outbound.IsOff);
        Assert.Equal(1, said.ToString().Split("outbound requests").Length - 1);
        Assert.Contains("Your claim is open.", answer);
        Assert.Empty(Sink.Turns());
    }

    sealed class Broken
    {
        public HttpRequestMessage Request => throw new InvalidOperationException("a fault in Cortad");
    }
}
