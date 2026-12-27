using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Cortad.Tests;

/// <summary>
/// A server that is not a web server of this process's, so what it costs does not change with
/// Cortad: it reads each request and answers with the same bytes.
/// </summary>
sealed class Responder : IDisposable
{
    const string Json = """{"id":"c1","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}]}""";

    static readonly byte[] Answer = Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {Json.Length}\r\n\r\n{Json}");

    readonly TcpListener _listener = new(IPAddress.Loopback, 0);

    public Responder()
    {
        _listener.Start();
        new Thread(Accept) { IsBackground = true }.Start();
    }

    public string Url => $"http://127.0.0.1:{((IPEndPoint)_listener.LocalEndpoint).Port}";

    public void Dispose() => _listener.Stop();

    void Accept()
    {
        try
        {
            while (true)
            {
                var socket = _listener.AcceptSocket();
                socket.NoDelay = true;
                new Thread(() => Serve(socket)) { IsBackground = true }.Start();
            }
        }
        catch (SocketException)
        {
        }
    }

    static void Serve(Socket socket)
    {
        using (socket)
        {
            var buffer = new byte[16 << 10];
            try
            {
                while (true)
                {
                    var read = Request.ReadWhole(socket, buffer);
                    if (read == 0) return;
                    socket.Send(Answer);
                }
            }
            catch (SocketException)
            {
            }
        }
    }
}

/// <summary>Reads one HTTP/1.1 message off a socket by its Content-Length, with no HttpClient in the way.</summary>
static class Request
{
    /// <summary>Returns the bytes read, or 0 when the peer closed the connection.</summary>
    public static int ReadWhole(Socket socket, byte[] buffer)
    {
        var filled = 0;
        while (true)
        {
            var n = socket.Receive(buffer, filled, buffer.Length - filled, SocketFlags.None);
            if (n == 0) return 0;
            filled += n;
            var end = buffer.AsSpan(0, filled).IndexOf("\r\n\r\n"u8);
            if (end < 0) continue;
            var body = end + 4 + ContentLength(buffer.AsSpan(0, end));
            if (filled >= body) return filled;
        }
    }

    static int ContentLength(ReadOnlySpan<byte> head)
    {
        var text = Encoding.ASCII.GetString(head);
        var at = text.IndexOf("Content-Length:", StringComparison.OrdinalIgnoreCase);
        if (at < 0) return 0;
        var line = text[(at + 15)..];
        var stop = line.IndexOf('\r');
        return int.Parse(stop < 0 ? line : line[..stop], System.Globalization.CultureInfo.InvariantCulture);
    }
}
