namespace Cortad.Tests;

public class TraitsTests
{
    static Dictionary<string, object?> Plan(string plan) => new() { ["plan"] = plan };

    public TraitsTests() => Traits.Reset();

    [Fact]
    public void TheTenThousandPeopleIdentifiedLastAreKeptHoweverManyCame()
    {
        Traits.Keep("first", Plan("old"));
        for (var i = 0; i < 25_000; i++) Traits.Keep("user-" + i, Plan("pro"));

        Assert.NotNull(Traits.For("user-24999"));
        Assert.NotNull(Traits.For("user-15000"));
        Assert.Null(Traits.For("first"));
    }

    [Fact]
    public void EachCallsTraitsAreLaidOverTheOnesBefore()
    {
        Traits.Keep("ana", Plan("pro"));
        Traits.Keep("ana", new Dictionary<string, object?> { ["region"] = "eu" });

        Assert.Equal("pro", Traits.For("ana")!["plan"]);
        Assert.Equal("eu", Traits.For("ana")!["region"]);
    }

    [Fact]
    public void IdentifyingAgainReplacesTheTraitsAndDoesNotCostAPlace()
    {
        for (var i = 0; i < 10_000; i++) Traits.Keep("user-" + i, Plan("pro"));
        Traits.Keep("user-0", Plan("team"));

        Assert.Equal("team", Traits.For("user-0")!["plan"]);
        Assert.NotNull(Traits.For("user-1"));
    }

    [Fact]
    public void NoTraitsLeavesWhatWasSaidBefore()
    {
        Traits.Keep("ana", Plan("pro"));
        Traits.Keep("ana", new Dictionary<string, object?>());

        Assert.Equal("pro", Traits.For("ana")!["plan"]);
    }

    [Fact]
    public void ALongValueAndALoneSurrogateAreMadeSafeToSend()
    {
        Traits.Keep("ana", new Dictionary<string, object?> { ["note"] = new string('x', 1000), ["half\ud83d"] = "a\ud83d", ["emoji"] = new string('x', 255) + "😀" });

        var traits = Traits.For("ana")!;

        Assert.Equal(256, ((string)traits["note"]!).Length);
        Assert.Equal("a�", traits["half�"]);
        Assert.Equal(new string('x', 255), traits["emoji"]);
    }

    [Fact]
    public void AtMostThirtyTwoTraitsAreKept()
    {
        Traits.Keep("ana", Enumerable.Range(0, 100).ToDictionary(i => "t" + i, i => (object?)i));

        Assert.Equal(32, Traits.For("ana")!.Count);
    }
}
