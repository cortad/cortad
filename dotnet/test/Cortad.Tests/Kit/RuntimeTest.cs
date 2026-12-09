using System.Net.Http.Headers;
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
        Runtime.Reset();
        Environment.SetEnvironmentVariable("CORTAD_DISABLED", null);
        Deming.Start();
        Sink = await Sink.Start();
        Model = await Upstream.Start();
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", Sink.Key);
        Environment.SetEnvironmentVariable("CORTAD_URL", Sink.Url);
    }

    public async Task DisposeAsync()
    {
        await Sink.DisposeAsync();
        await Model.DisposeAsync();
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", null);
        Environment.SetEnvironmentVariable("CORTAD_URL", null);
        Runtime.Reset();
    }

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
