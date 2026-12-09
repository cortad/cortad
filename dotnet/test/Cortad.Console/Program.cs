using System.Net;
using System.Net.Sockets;
using System.Text;

Cortad.Deming.Start();

// A program with no web server: one model call, and the turn that comes of it, on a runtime that has no ASP.NET Core.

var model = Listen();
var cortad = Listen();
var posts = 0;
var signed = false;
_ = Task.Run(() => Serve(model, _ => """{"id":"c1","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}]}"""));
_ = Task.Run(() => Serve(cortad, request =>
{
    posts++;
    signed |= request.Headers["X-Cortad-Signature"]?.StartsWith("v1=", StringComparison.Ordinal) == true && request.Headers["Content-Encoding"] == "gzip";
    return "{}";
}));

Environment.SetEnvironmentVariable("CORTAD_API_KEY", "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx");
Environment.SetEnvironmentVariable("CORTAD_URL", cortad.Prefixes.Single().TrimEnd('/'));

using var client = new HttpClient();
using var response = await client.PostAsync(
    model.Prefixes.Single() + "v1/chat/completions",
    new StringContent("""{"model":"gpt-test","messages":[{"role":"user","content":"Is my claim open?"}]}""", Encoding.UTF8, "application/json"));
var answer = await response.Content.ReadAsStringAsync();
await Cortad.Deming.FlushAsync(new CancellationTokenSource(TimeSpan.FromSeconds(10)).Token);

var web = AppDomain.CurrentDomain.GetAssemblies().Any(a => a.GetName().Name!.StartsWith("Microsoft.AspNetCore", StringComparison.Ordinal));
Console.WriteLine($"answer={answer.Contains("Your claim is open.")} posts={posts} signed={signed} aspnetcore={web}");

static HttpListener Listen()
{
    var probe = new TcpListener(IPAddress.Loopback, 0);
    probe.Start();
    var port = ((IPEndPoint)probe.LocalEndpoint).Port;
    probe.Stop();
    var listener = new HttpListener();
    listener.Prefixes.Add($"http://127.0.0.1:{port}/");
    listener.Start();
    return listener;
}

static async Task Serve(HttpListener listener, Func<HttpListenerRequest, string> answer)
{
    while (true)
    {
        var context = await listener.GetContextAsync();
        await context.Request.InputStream.CopyToAsync(Stream.Null);
        var body = Encoding.UTF8.GetBytes(answer(context.Request));
        context.Response.ContentType = "application/json";
        await context.Response.OutputStream.WriteAsync(body);
        context.Response.Close();
    }
}
