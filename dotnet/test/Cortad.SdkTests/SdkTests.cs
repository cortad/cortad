using System.ClientModel;
using System.ClientModel.Primitives;
using System.Text;
using Anthropic;
using Anthropic.Models.Messages;
using Microsoft.Extensions.AI;
using Microsoft.Extensions.DependencyInjection;
using OpenAI;
using OpenAI.Chat;

namespace Cortad.SdkTests;

[Collection("served")]
public class SdkTests(Served served)
{
    [Fact]
    public async Task PlainHttpClientNeedsNoLineButStart()
    {
        var turns = await served.Serve(async _ =>
        {
            using var client = new HttpClient();
            foreach (var stream in new[] { false, true })
            {
                var body = $$"""{"stream":{{(stream ? "true" : "false")}},"model":"gpt-test","messages":[{"role":"user","content":"{{Served.Asked}}"}]}""";
                using var response = await client.PostAsync(served.Origin + "/openai/v1/chat/completions", new StringContent(body, Encoding.UTF8, "application/json"));
                await response.Content.ReadAsStringAsync();
            }
        });

        Served.Read(turns, "gpt-test");
    }

    [Fact]
    public async Task OpenAIDotNet()
    {
        var chat = new ChatClient("gpt-test", new ApiKeyCredential("sk-test"), OpenAIOptions());
        var turns = await served.Serve(async _ =>
        {
            ChatCompletion whole = await chat.CompleteChatAsync(new UserChatMessage(Served.Asked));
            Assert.Contains("Your claim", whole.Content[0].Text);
            await foreach (var chunk in chat.CompleteChatStreamingAsync(new UserChatMessage(Served.Asked))) { }
        });

        Served.Read(turns, "gpt-test");
    }

    [Fact]
    public async Task MicrosoftExtensionsAIOverOpenAI()
    {
        IChatClient chat = new ChatClient("gpt-test", new ApiKeyCredential("sk-test"), OpenAIOptions()).AsIChatClient();
        var turns = await served.Serve(async _ =>
        {
            var whole = await chat.GetResponseAsync(Served.Asked);
            Assert.Contains("Your claim", whole.Text);
            await foreach (var chunk in chat.GetStreamingResponseAsync(Served.Asked)) { }
        });

        Served.Read(turns, "gpt-test");
    }

    [Fact]
    public async Task AnthropicDotNet()
    {
        var client = new AnthropicClient { ApiKey = "sk-ant-test", BaseUrl = served.Origin + "/anthropic", MaxRetries = 0 };
        var parameters = new MessageCreateParams
        {
            Model = "claude-test",
            MaxTokens = 100,
            Messages = [new UserMessageParam(Served.Asked)],
        };
        var turns = await served.Serve(async _ =>
        {
            var whole = await client.Messages.Create(parameters);
            Assert.NotEmpty(whole.Content);
            await foreach (var chunk in client.Messages.CreateStreaming(parameters)) { }
        });

        Served.Read(turns, "claude-test");
    }

    [Fact]
    public async Task AClientFromIHttpClientFactoryWithItsOwnHandlers()
    {
        var turns = await served.Serve(
            async services =>
            {
                var http = services.GetRequiredService<IHttpClientFactory>().CreateClient("model");
                foreach (var stream in new[] { false, true })
                {
                    var body = $$"""{"stream":{{(stream ? "true" : "false")}},"model":"gpt-test","messages":[{"role":"user","content":"{{Served.Asked}}"}]}""";
                    using var response = await http.PostAsync("/openai/v1/chat/completions", new StringContent(body, Encoding.UTF8, "application/json"));
                    await response.Content.ReadAsStringAsync();
                }
            },
            services => services.AddHttpClient("model", c => c.BaseAddress = new Uri(served.Origin)).AddHttpMessageHandler(() => new Marker()));

        Served.Read(turns, "gpt-test");
    }

    OpenAIClientOptions OpenAIOptions() => new() { Endpoint = new Uri(served.Origin + "/openai/v1"), RetryPolicy = new ClientRetryPolicy(0) };

    sealed class Marker : DelegatingHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            request.Headers.Add("X-Marker", "app");
            return base.SendAsync(request, cancellationToken);
        }
    }
}
