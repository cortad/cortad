using System.Diagnostics;
using System.Net;
using Microsoft.AspNetCore.Http;

namespace Cortad.Tests;

public class WireLimitsTests : RuntimeTest
{
    [Fact]
    public void ARetryWaitsOneTwoFourAndEightSecondsAndNeverMoreThanAMinute()
    {
        var unit = Wire.BackoffUnit;
        Wire.BackoffUnit = TimeSpan.FromSeconds(1);
        try
        {
            Assert.Equal([1, 2, 4, 8], new[] { 1, 2, 3, 4 }.Select(n => (int)Wire.Backoff(n).TotalSeconds));
            Assert.Equal(TimeSpan.FromMinutes(1), Wire.Backoff(60));
        }
        finally
        {
            Wire.BackoffUnit = unit;
        }
    }

    [Fact]
    public async Task FlushSendsNowWithoutWaitingOutTheIdleSecond()
    {
        var idle = Wire.Idle;
        Wire.Idle = TimeSpan.FromSeconds(30);
        try
        {
            Turns.Send();
            var clock = Stopwatch.StartNew();
            await Deming.FlushAsync().WaitAsync(TimeSpan.FromSeconds(10));

            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(5), $"flush took {clock.Elapsed}");
            Assert.Single(Sink.Turns());
        }
        finally
        {
            Wire.Idle = idle;
        }
    }

    [Fact]
    public async Task AFifthFailureDropsTheBatchAndTheNextOneCountsIt()
    {
        Sink.Failing = 100;
        Turns.Send();
        await Eventually(() => Sink.Attempts >= 5);
        await Task.Delay(100);
        Assert.Equal(5, Sink.Attempts);
        Assert.Empty(Sink.Turns());

        Sink.Failing = 0;
        Turns.Send();
        await Sink.Wait(1);
        Assert.Equal(1, Sink.Batches.Last().RootElement.GetProperty("dropped").GetInt32());
        Assert.Equal(0, ByteBuffer.Held);
    }

    [Fact]
    public async Task TooManyRequestsIsRetriedAndOtherClientErrorsAreNot()
    {
        Sink.FailWith = StatusCodes.Status429TooManyRequests;
        Sink.Failing = 2;
        Turns.Send();
        await Sink.Wait(1);
        Assert.Equal(3, Sink.Attempts);

        Sink.FailWith = StatusCodes.Status400BadRequest;
        Sink.Failing = 1;
        var before = Sink.Attempts;
        Turns.Send();
        await Eventually(() => Sink.Attempts > before);
        await Task.Delay(200);
        Assert.Equal(before + 1, Sink.Attempts);
        Assert.Single(Sink.Turns());
    }

    [Fact]
    public async Task OnlyTenThousandTurnsWaitAndTheOldestDroppedAreCounted()
    {
        var idle = Wire.Idle;
        Wire.Idle = TimeSpan.FromSeconds(60);
        try
        {
            for (var i = 0; i < 10_050; i++) Turns.Send();
            await Sink.Wait(10_000);
            await Task.Delay(100);

            Assert.Equal(10_000, Sink.Turns().Count);
            Assert.Equal(50, Sink.Batches.First().RootElement.GetProperty("dropped").GetInt32());
        }
        finally
        {
            Wire.Idle = idle;
        }
        Assert.Equal(0, ByteBuffer.Held);
    }

    [Fact]
    public async Task AFullBatchIsSplitSoNoPostCarriesMoreThanEightMebibytes()
    {
        for (var i = 0; i < 3; i++) Turns.Send(gotBytes: 3 << 20);

        await Sink.Wait(3);

        Assert.True(Sink.Batches.Count() >= 2);
        Assert.All(Sink.Batches, b => Assert.InRange(b.RootElement.GetProperty("raw").GetArrayLength(), 1, 2));
    }

    [Fact]
    public void AllTheBuffersTogetherHoldNoMoreThanSixtyFourMebibytes()
    {
        var buffers = Enumerable.Range(0, 3).Select(_ => new ByteBuffer()).ToArray();
        var chunk = new byte[30 << 20];
        try
        {
            foreach (var buffer in buffers) buffer.Add(chunk, 40 << 20);

            Assert.True(ByteBuffer.Held <= ByteBuffer.MostHeld);
            Assert.True(buffers[2].Cut);
            Assert.Equal(0, buffers[2].Length);
        }
        finally
        {
            foreach (var buffer in buffers) buffer.Take();
        }
        Assert.Equal(0, ByteBuffer.Held);
    }

    [Fact]
    public async Task ASignedBatchIsNeverFollowedToAnotherHost()
    {
        await using var elsewhere = await Sink.Start();
        await using var app = Apps.Build();
        app.MapPost("/api/v1/turns", (HttpContext http) =>
        {
            http.Response.StatusCode = StatusCodes.Status307TemporaryRedirect;
            http.Response.Headers.Location = elsewhere.Url + "/api/v1/turns";
        });
        await app.StartAsync();
        Runtime.Reset();
        Environment.SetEnvironmentVariable("CORTAD_URL", app.Urls.First());

        Turns.Send();
        await Task.Delay(500);
        await Deming.FlushAsync();
        await Task.Delay(200);

        Assert.Equal(0, elsewhere.Attempts);
        Assert.Equal(0, ByteBuffer.Held);
    }

    [Fact]
    public async Task ACallLeftOpenOutsideAnyRequestIsSentOnceQuietAndGivesItsBytesBack()
    {
        var late = Turn.LateCalls;
        Turn.LateCalls = TimeSpan.FromMilliseconds(300);
        try
        {
            using var response = await new HttpClient().SendAsync(
                new HttpRequestMessage(HttpMethod.Post, Model.Url + "/v1/chat/completions") { Content = new StringContent(Question, System.Text.Encoding.UTF8, "application/json") },
                HttpCompletionOption.ResponseHeadersRead);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.True(ByteBuffer.Held > 0);

            var turn = Assert.Single(await Sink.Wait(1));

            Assert.Single(turn.GetProperty("calls").EnumerateArray());
        }
        finally
        {
            Turn.LateCalls = late;
        }
        Assert.Equal(0, ByteBuffer.Held);
    }

    static async Task Eventually(Func<bool> done)
    {
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (!done() && DateTime.UtcNow < deadline) await Task.Delay(10);
        Assert.True(done());
    }
}
