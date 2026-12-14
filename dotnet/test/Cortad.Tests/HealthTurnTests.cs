using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;

namespace Cortad.Tests;

public class HealthTurnTests : RuntimeTest
{
    const string Asked = """{"model":"gpt-test","messages":[{"role":"user","content":"Hi, my name is Ana Ruiz, MRN: 12345678."}],"metadata":{"patient_name":"Ana Ruiz","mrn":12345678}}""";
    const string Misspelled = "cortad: CORTAD_MASK is not \"health\"; health masking is on.";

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
        Assert.Equal(mask == "health" ? 0 : 1, Regex.Matches(said, Regex.Escape(Misspelled)).Count);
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
    public void OutsideAnyRequestHideDoesNothingAndDoesNotThrow()
    {
        Deming.Hide("Ana Ruiz");
        Deming.Hide(null!);

        Assert.Null(Ambient.Current);
    }

    async Task<(JsonElement Turn, string Said)> Ask(string? mask)
    {
        Environment.SetEnvironmentVariable("CORTAD_MASK", mask);
        var said = new StringWriter();
        var stderr = Console.Error;
        Console.SetError(said);
        try
        {
            Runtime.Reset();
            await using var app = Apps.Build();
            app.MapGet("/", async () =>
            {
                Deming.Identify("patient-7", new Dictionary<string, object?> { ["first_name"] = "Ana", ["plan"] = "care" });
                Deming.Hide("Ana Ruiz", "  ", null);
                await Chat(new HttpClient(), Model.Url, Asked);
                return "Ruiz, your results are in.";
            });
            await app.StartAsync();
            await new HttpClient().GetStringAsync(app.Urls.First());
            return (Assert.Single(await Sink.Wait(1)), said.ToString());
        }
        finally
        {
            Console.SetError(stderr);
        }
    }

    static JsonElement Sent(JsonElement turn) =>
        JsonDocument.Parse(turn.GetProperty("calls")[0].GetProperty("sent").GetString()!).RootElement;
}
