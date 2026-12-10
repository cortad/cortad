namespace Cortad.Tests;

public class SetupTests
{
    [Fact]
    public async Task ARuntimeReachedWhileATestStartsStillSendsThatTestsTurns()
    {
        // As the test before leaves it, with its wire's thread still posting: each post asks the runtime whether it is on.
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", null);
        var test = new Started();
        using var stop = new CancellationTokenSource();
        var posting = Task.Run(() =>
        {
            while (!stop.IsCancellationRequested) _ = Runtime.On;
        });
        try
        {
            await test.InitializeAsync();
        }
        finally
        {
            await stop.CancelAsync();
            await posting;
        }

        try
        {
            await RuntimeTest.Chat(new HttpClient(), test.Model.Url);
            Assert.Single(await test.Sink.Wait(1));
        }
        finally
        {
            await test.DisposeAsync();
        }
    }

    sealed class Started : RuntimeTest
    {
    }
}
