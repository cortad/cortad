using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Cortad.SdkTests;

/// <summary>
/// Calls a model through each SDK people use, with Cortad watching, against the stand-in server the npm
/// package's tests use (test/serve.mjs). That server reads what arrives as Cortad's API does, so each
/// test checks the turn Deming will read.
/// </summary>
public sealed class Served : IAsyncLifetime
{
    public const string Asked = "Is my claim open?";
    const string Key = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx";

    Process _node = null!;
    HttpClient _client = null!;

    public string Origin { get; private set; } = "";

    public async Task InitializeAsync()
    {
        var serve = Path.Combine(RepositoryRoot(), "test", "serve.mjs");
        _node = Process.Start(new ProcessStartInfo("node", serve) { RedirectStandardOutput = true, UseShellExecute = false })!;
        Origin = (await _node.StandardOutput.ReadLineAsync())!.Trim();
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", Key);
        Environment.SetEnvironmentVariable("CORTAD_URL", Origin);
        // The header the app's own gateway sets to the person it signed in, named to Cortad.
        Environment.SetEnvironmentVariable("CORTAD_USER_HEADER", "X-User-Id");
        Deming.Start();
        _client = new HttpClient();
    }

    // What the app's id for a person or a conversation leaves as: an HMAC keyed with the API key.
    static string Digest(string kind, string id) =>
        Convert.ToHexString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(Key), Encoding.UTF8.GetBytes($"cortad:{kind}:{id}"))).ToLowerInvariant();

    public Task DisposeAsync()
    {
        _node.Kill();
        _node.Dispose();
        return Task.CompletedTask;
    }

    /// <summary>
    /// Runs <paramref name="ask"/> inside one request a minimal ASP.NET Core app serves, as the person
    /// "person-1" in conversation "conv-dotnet-1", and returns the turns Deming read from it.
    /// </summary>
    public async Task<List<JsonElement>> Serve(Func<IServiceProvider, Task> ask, Action<IServiceCollection>? services = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        services?.Invoke(builder.Services);
        await using var app = builder.Build();
        app.MapPost("/chat", async (HttpContext http) =>
        {
            using var input = await JsonDocument.ParseAsync(http.Request.Body);
            await ask(http.RequestServices);
            http.Response.ContentType = "text/plain";
            await http.Response.WriteAsync("Your claim is open.");
        });
        await app.StartAsync();

        var before = (await Turns()).Count;
        using var request = new HttpRequestMessage(HttpMethod.Post, app.Urls.First() + "/chat")
        {
            Content = new StringContent("""{"conversationId":"conv-dotnet-1"}""", Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("X-User-Id", "person-1");
        using var response = await _client.SendAsync(request);
        response.EnsureSuccessStatusCode();

        for (var deadline = DateTime.UtcNow.AddSeconds(5); DateTime.UtcNow < deadline; await Task.Delay(20))
        {
            await Deming.FlushAsync();
            var all = await Turns();
            if (all.Count > before) return all[before..];
        }
        throw new TimeoutException("no turn arrived");
    }

    /// <summary>Checks the turn Deming reads: both calls, their model, what the person asked and the answer.</summary>
    public static void Read(List<JsonElement> turns, string model)
    {
        var turn = Assert.Single(turns);
        var calls = turn.GetProperty("calls").EnumerateArray().ToList();
        Assert.Equal(2, calls.Count);
        foreach (var call in calls)
        {
            Assert.Equal(model, call.GetProperty("model").GetString());
            Assert.Contains("Your claim", call.GetProperty("output").GetRawText());
            Assert.False(call.TryGetProperty("error", out var error) && error.ValueKind != JsonValueKind.Null);
        }
        Assert.Equal(Asked, turn.GetProperty("input").GetString());
        Assert.Equal("Your claim is open.", turn.GetProperty("output").GetString());
        Assert.Equal(Digest("conversation", "conv-dotnet-1"), turn.GetProperty("conversation").GetString());
        Assert.Equal(Digest("user", "person-1"), turn.GetProperty("user").GetString());
    }

    async Task<List<JsonElement>> Turns()
    {
        using var batches = JsonDocument.Parse(await _client.GetStringAsync(Origin + "/__batches"));
        return batches.RootElement.EnumerateArray()
            .Where(b => b.GetProperty("body").TryGetProperty("sdk", out var sdk) && sdk.GetString()!.StartsWith("cortad-dotnet/", StringComparison.Ordinal))
            .SelectMany(b => b.GetProperty("body").GetProperty("turns").EnumerateArray())
            .Select(t => t.Clone())
            .ToList();
    }

    static string RepositoryRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "test", "serve.mjs"))) return dir.FullName;
        }
        throw new FileNotFoundException("test/serve.mjs");
    }
}

[CollectionDefinition("served")]
public sealed class ServedCollection : ICollectionFixture<Served>;
