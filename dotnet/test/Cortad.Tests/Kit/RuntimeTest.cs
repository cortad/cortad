using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Cortad.Tests;

/// <summary>A test that runs with Deming on, pointed at a stand-in for Cortad and a stand-in provider.</summary>
public abstract class RuntimeTest : IAsyncLifetime
{
    internal const string Question = """{"model":"gpt-test","messages":[{"role":"system","content":"You answer claims."},{"role":"user","content":"Is my claim open?"}]}""";

    internal Sink Sink = null!;
    internal Upstream Model = null!;

    public async Task InitializeAsync()
    {
        Watching.End();
        Sink = await Sink.Start();
        Model = await Upstream.Start();
        // All the runtime reads is in place before it is reset: anything that reaches it from then on, such
        // as the last test's wire posting late, opens it on this sink instead of finding no key and
        // keeping Deming off for the second it waits to look again.
        Environment.SetEnvironmentVariable("CORTAD_DISABLED", null);
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", Sink.Key);
        Environment.SetEnvironmentVariable("CORTAD_URL", Sink.Url);
        // The header these apps' own gateway sets to the person it signed in, named to Cortad.
        Environment.SetEnvironmentVariable("CORTAD_USER_HEADER", "X-User-Id");
        Environment.SetEnvironmentVariable("CORTAD_MASK", null);
        Runtime.Reset();
        Deming.Start();
    }

    public async Task DisposeAsync()
    {
        await Sink.DisposeAsync();
        await Model.DisposeAsync();
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", null);
        Environment.SetEnvironmentVariable("CORTAD_URL", null);
        Environment.SetEnvironmentVariable("CORTAD_USER_HEADER", null);
        Environment.SetEnvironmentVariable("CORTAD_MASK", null);
        Runtime.Reset();
    }

    /// <summary>What the app's id for a person or a conversation leaves as: an HMAC keyed with the API key.</summary>
    internal static string Digest(string kind, string id) =>
        Convert.ToHexString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(Sink.Key), Encoding.UTF8.GetBytes($"cortad:{kind}:{id}"))).ToLowerInvariant();

    internal static async Task<string> Chat(HttpClient client, string url, string body = Question, CancellationToken cancel = default)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, url + "/v1/chat/completions")
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        using var response = await client.SendAsync(request, cancel);
        return await response.Content.ReadAsStringAsync(cancel);
    }

    
}
