using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Server.Kestrel.Core;

namespace Cortad.Tests;

public class OutboundTests : RuntimeTest
{
    static readonly byte[] QuestionBytes = Encoding.UTF8.GetBytes(Question);

    public static TheoryData<string> Kinds => ["string", "bytes", "json", "one-pass stream", "memory"];

    [Fact]
    public async Task ACallOutsideAnyRequestIsATurnOfItsOwn()
    {
        await Chat(new HttpClient(), Model.Url);
        using (await new HttpClient().GetAsync(Model.Url + "/search")) { }

        var turn = Assert.Single(await Sink.Wait(1));
        await Task.Delay(30);
        Assert.Single(Sink.Turns());
        Assert.Single(turn.GetProperty("calls").EnumerateArray());
        Assert.False(turn.TryGetProperty("steps", out _));
    }

    [Theory]
    [MemberData(nameof(Kinds))]
    public async Task TheProviderAndTheAppSeeTheSameBytesWithAndWithoutCortad(string kind)
    {
        var bare = await Bare(() => Exchange(kind, gzip: false));
        var watched = await Exchange(kind, gzip: false);

        Assert.Equal(QuestionBytes, watched.Sent);
        Assert.Equal(bare.Sent, watched.Sent);
        Assert.Equal(bare.Headers, watched.Headers);
        Assert.Equal(bare.Answer, watched.Answer);
        var call = Assert.Single((await Sink.Wait(1))[0].GetProperty("calls").EnumerateArray());
        Assert.Contains("Is my claim open?", call.GetProperty("sent").GetString());
        Assert.Contains("Your claim is open.", call.GetProperty("got").GetString());
    }

    [Fact]
    public async Task ACompressedAnswerReachesTheAppCompressedAndIsReadDecoded()
    {
        var bare = await Bare(() => Exchange("string", gzip: true));
        var watched = await Exchange("string", gzip: true);

        Assert.Equal(bare.Answer, watched.Answer);
        Assert.Equal(bare.Headers, watched.Headers);
        using var plain = new GZipStream(new MemoryStream(Encoding.Latin1.GetBytes(watched.Answer)), CompressionMode.Decompress);
        Assert.Contains("Your claim is open.", new StreamReader(plain).ReadToEnd());
        var call = Assert.Single((await Sink.Wait(1))[0].GetProperty("calls").EnumerateArray());
        Assert.Contains("\"content\":\"Your claim is open.\"", call.GetProperty("got").GetString());
    }

    [Fact]
    public async Task ADecompressingHandlerStillGetsItsPlainAnswerAndTheCallIsKeptPlain()
    {
        using var client = new HttpClient(new SocketsHttpHandler { AutomaticDecompression = DecompressionMethods.All });
        var answer = await Chat(client, Model.Url);

        Assert.Contains("Your claim is open.", answer);
        var call = Assert.Single((await Sink.Wait(1))[0].GetProperty("calls").EnumerateArray());
        Assert.Contains("\"content\":\"Your claim is open.\"", call.GetProperty("got").GetString());
    }

    [Fact]
    public async Task NoHeaderIsAddedToACallMadeOutsideAnActivity()
    {
        Assert.Null(Activity.Current);
        await Chat(new HttpClient(), Model.Url);

        Assert.DoesNotContain("traceparent", Model.Received.Single().Headers.Keys);
    }

    [Fact]
    public async Task TheActivityEventsWouldHaveAddedOne()
    {
        using var events = new ActivityEvents();
        using var listeners = DiagnosticListener.AllListeners.Subscribe(events);
        await Chat(new HttpClient(), Model.Url);

        Assert.Contains("traceparent", Model.Received.Single().Headers.Keys);
    }

    [Fact]
    public async Task AStreamReachesTheAppChunkByChunk()
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, Model.Url + "/v1/chat/completions?gate=1")
        {
            Content = new StringContent(Question.Replace("{\"model", "{\"stream\":true,\"model"), Encoding.UTF8, "application/json"),
        };
        using var response = await new HttpClient().SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync());

        // The server holds its second chunk until the app has read the first: a buffered body would deadlock here.
        var first = await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Contains("Your claim ", first);
        Model.Gate.SetResult();
        var rest = await reader.ReadToEndAsync();
        Assert.Contains("[DONE]", rest);

        var call = Assert.Single((await Sink.Wait(1))[0].GetProperty("calls").EnumerateArray());
        Assert.StartsWith("text/event-stream", call.GetProperty("type").GetString());
        Assert.True(call.GetProperty("first").GetInt64() > 0);
        Assert.False(call.TryGetProperty("error", out _));
        Assert.Contains("[DONE]", call.GetProperty("got").GetString());
    }

    [Fact]
    public async Task AStreamClosedEarlyIsCutAndOneClosedAtItsEndIsNot()
    {
        foreach (var cut in new[] { true, false })
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, Model.Url + "/v1/chat/completions" + (cut ? "?cut=1" : ""))
            {
                Content = new StringContent(Question.Replace("{\"model", "{\"stream\":true,\"model"), Encoding.UTF8, "application/json"),
            };
            using var response = await new HttpClient().SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
            using var stream = await response.Content.ReadAsStreamAsync();
            await stream.ReadExactlyAsync(new byte[16]);
            if (!cut) await stream.CopyToAsync(Stream.Null);
        }

        var turns = await Sink.Wait(2);
        var calls = turns.Select(t => t.GetProperty("calls")[0]).OrderBy(c => c.GetProperty("start").GetInt64()).ToList();
        Assert.Equal("AbortError", calls[0].GetProperty("error").GetProperty("name").GetString());
        Assert.False(calls[1].TryGetProperty("error", out _));
    }

    [Fact]
    public async Task ACallThatFailsFailsAsItDidAndIsKeptAsFailed()
    {
        var bare = await Bare(Refused);
        var watched = await Refused();

        Assert.Equal(bare, watched);
        var call = Assert.Single((await Sink.Wait(1))[0].GetProperty("calls").EnumerateArray());
        Assert.Equal("Error", call.GetProperty("error").GetProperty("name").GetString());
        Assert.Equal(0, call.GetProperty("status").GetInt32());
    }

    [Fact]
    public async Task ACallOverHttp2IsKeptWhole()
    {
        await using var model = await Upstream.Start(HttpProtocols.Http2);
        using var request = new HttpRequestMessage(HttpMethod.Post, model.Url + "/v1/chat/completions")
        {
            Version = HttpVersion.Version20,
            VersionPolicy = HttpVersionPolicy.RequestVersionExact,
            Content = new StringContent(Question, Encoding.UTF8, "application/json"),
        };
        using var response = await new HttpClient().SendAsync(request);
        Assert.Equal(HttpVersion.Version20, response.Version);
        Assert.Contains("Your claim is open.", await response.Content.ReadAsStringAsync());

        var call = Assert.Single((await Sink.Wait(1))[0].GetProperty("calls").EnumerateArray());
        Assert.Contains("\"content\":\"Your claim is open.\"", call.GetProperty("got").GetString());
        Assert.Contains("Is my claim open?", call.GetProperty("sent").GetString());
    }

    [Fact]
    public async Task TheAppsOwnContentIsDisposedWithTheRequestAsItIsWithoutCortad()
    {
        async Task<bool> Disposed()
        {
            var content = new Tracked(QuestionBytes);
            using (var request = new HttpRequestMessage(HttpMethod.Post, Model.Url + "/v1/chat/completions") { Content = content })
            {
                using var response = await new HttpClient().SendAsync(request);
                await response.Content.ReadAsStringAsync();
            }
            return content.Disposed;
        }

        Assert.True(await Bare(Disposed));
        Assert.True(await Disposed());
    }

    async Task<(byte[] Sent, Dictionary<string, string> Headers, string Answer)> Exchange(string kind, bool gzip)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, Model.Url + "/v1/chat/completions") { Content = Content(kind) };
        if (gzip) request.Headers.AcceptEncoding.ParseAdd("gzip");
        using var response = await new HttpClient().SendAsync(request);
        var answer = gzip
            ? Encoding.Latin1.GetString(await response.Content.ReadAsByteArrayAsync())
            : await response.Content.ReadAsStringAsync();
        var (sent, headers) = Model.Received.Last();
        return (sent, headers, answer);
    }

    static HttpContent Content(string kind)
    {
        HttpContent content = kind switch
        {
            "string" => new StringContent(Question, Encoding.UTF8, "application/json"),
            "bytes" => new ByteArrayContent(QuestionBytes),
            "json" => JsonContent.Create(JsonDocument.Parse(Question).RootElement),
            "one-pass stream" => new StreamContent(new OnePass(QuestionBytes)),
            _ => new ReadOnlyMemoryContent(QuestionBytes),
        };
        if (kind is "bytes" or "one-pass stream" or "memory") content.Headers.ContentType = new("application/json");
        return content;
    }

    static async Task<string> Refused()
    {
        try
        {
            await Chat(new HttpClient(), "http://127.0.0.1:1");
            return "answered";
        }
        catch (HttpRequestException e)
        {
            return e.GetType().Name + ":" + e.HttpRequestError;
        }
    }

    // The same exchange with Cortad not watching, to compare what the provider and the app see.
    static async Task<T> Bare<T>(Func<Task<T>> run)
    {
        Watching.End();
        try { return await run(); }
        finally { Watching.Begin(); }
    }

    sealed class Tracked : HttpContent
    {
        readonly byte[] _bytes;

        public Tracked(byte[] bytes)
        {
            _bytes = bytes;
            Headers.ContentType = new("application/json");
        }

        public bool Disposed { get; private set; }

        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) => stream.WriteAsync(_bytes).AsTask();

        protected override bool TryComputeLength(out long length)
        {
            length = _bytes.Length;
            return true;
        }

        protected override void Dispose(bool disposing)
        {
            Disposed = true;
            base.Dispose(disposing);
        }
    }

    sealed class OnePass(byte[] bytes) : Stream
    {
        readonly MemoryStream _inner = new(bytes);
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override int Read(byte[] buffer, int offset, int count) => _inner.Read(buffer, offset, count);
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    // What a listener that asks for the request activity makes .NET do: start one and send its trace header.
    sealed class ActivityEvents : IObserver<DiagnosticListener>, IObserver<KeyValuePair<string, object?>>, IDisposable
    {
        readonly List<IDisposable> _subscriptions = [];

        public void OnNext(DiagnosticListener listener)
        {
            if (listener.Name == "HttpHandlerDiagnosticListener")
            {
                _subscriptions.Add(listener.Subscribe(this, (name, _, _) => name.StartsWith("System.Net.Http.HttpRequestOut", StringComparison.Ordinal)));
            }
        }

        public void Dispose() => _subscriptions.ForEach(s => s.Dispose());

        public void OnNext(KeyValuePair<string, object?> value) { }
        public void OnCompleted() { }
        public void OnError(Exception error) { }
    }
}
