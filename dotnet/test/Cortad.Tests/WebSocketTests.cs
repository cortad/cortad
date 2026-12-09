using System.Net;
using System.Net.WebSockets;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;

namespace Cortad.Tests;

public class WebSocketTests : RuntimeTest
{
    [Theory]
    [InlineData(HttpProtocols.Http1)]
    [InlineData(HttpProtocols.Http2)]
    public async Task EachModelCallOnASocketIsATurnOfItsOwnSentWhileTheSocketIsOpen(HttpProtocols protocols)
    {
        await using var app = Apps.Build(protocols);
        app.UseWebSockets();
        app.Map("/chat", async (HttpContext http) =>
        {
            using var socket = await http.WebSockets.AcceptWebSocketAsync();
            var buffer = new byte[256];
            while (true)
            {
                var received = await socket.ReceiveAsync(buffer, default);
                if (received.MessageType == WebSocketMessageType.Close) break;
                var answer = await Chat(new HttpClient(), Model.Url);
                await socket.SendAsync(Encoding.UTF8.GetBytes(answer), WebSocketMessageType.Text, true, default);
            }
            await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", default);
        });
        await app.StartAsync();
        using var client = new ClientWebSocket();
        if (protocols == HttpProtocols.Http2)
        {
            client.Options.HttpVersion = HttpVersion.Version20;
            client.Options.HttpVersionPolicy = HttpVersionPolicy.RequestVersionExact;
        }
        var address = new Uri(app.Urls.First().Replace("http", "ws") + "/chat");
        if (protocols == HttpProtocols.Http2) await client.ConnectAsync(address, new HttpMessageInvoker(new SocketsHttpHandler()), default);
        else await client.ConnectAsync(address, default);
        var reply = new byte[4096];
        for (var i = 0; i < 3; i++)
        {
            await client.SendAsync("hello"u8.ToArray(), WebSocketMessageType.Text, true, default);
            Assert.Contains("Your claim is open.", Encoding.UTF8.GetString(reply, 0, (await client.ReceiveAsync(reply, default)).Count));
        }

        var turns = await Sink.Wait(3);

        Assert.Equal(3, turns.Select(t => t.GetProperty("id").GetString()).Distinct().Count());
        Assert.All(turns, t => Assert.Single(t.GetProperty("calls").EnumerateArray()));
        Assert.Equal(WebSocketState.Open, client.State);
    }
}
