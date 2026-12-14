using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;

namespace Cortad;

internal enum Outcome { Sent, Retry, Drop }

/// <summary>One batch of turns, encoded off every request: gzipped, signed and posted.</summary>
internal sealed class Delivery(string endpoint, string key, string release, bool health)
{
    const int MostBytes = 8 << 20;

    // A redirect would carry the signed batch to a host the address check never approved.
    readonly HttpClient _client = new(new SocketsHttpHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(10) };

    /// <summary>
    /// Sends what fits of the batch and says how many turns that was; the rest go next. A batch that
    /// grows past the inflated limit is not sent.
    /// </summary>
    public Outcome Post(IReadOnlyList<Turn> batch, int dropped, out int taken)
    {
        var body = Pack(batch, dropped, out taken);
        if (body is null) return Outcome.Drop;
        if (body.Length == 0) return Outcome.Sent;
        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint) { Content = new ByteArrayContent(body) };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        request.Content.Headers.ContentEncoding.Add("gzip");
        Signer.Sign(request, key, body);
        try
        {
            using var response = _client.Send(request, HttpCompletionOption.ResponseHeadersRead);
            return response.StatusCode switch
            {
                < (HttpStatusCode)300 => Outcome.Sent,
                HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => Refused(),
                HttpStatusCode.TooManyRequests or >= HttpStatusCode.InternalServerError => Outcome.Retry,
                _ => Outcome.Drop,
            };
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or IOException)
        {
            return Outcome.Retry;
        }
    }

    static Outcome Refused()
    {
        if (Runtime.Wire is { } wire) Runtime.Lose(wire);
        return Outcome.Drop;
    }

    byte[]? Pack(IReadOnlyList<Turn> batch, int dropped, out int taken)
    {
        var turns = new List<byte[]>();
        var size = 0;
        taken = 0;
        foreach (var turn in batch)
        {
            var encoded = TurnWriter.Encode(turn, release, key, health);
            if (size + encoded.Length > MostBytes && turns.Count > 0) break;
            taken++;
            if (encoded.Length == 0) continue;
            size += encoded.Length;
            turns.Add(encoded);
        }
        if (turns.Count == 0 && dropped == 0) return [];
        using var plain = new MemoryStream();
        using (var json = new Utf8JsonWriter(plain))
        {
            json.WriteStartObject();
            json.WriteString("sdk", "cortad-dotnet/" + Deming.Version);
            if (release.Length > 0) json.WriteString("release", release);
            else json.WriteNull("release");
            json.WriteNumber("dropped", dropped);
            json.WriteStartArray("turns");
            json.WriteEndArray();
            json.WriteStartArray("signals");
            json.WriteEndArray();
            json.WriteStartArray("raw");
            foreach (var encoded in turns) json.WriteRawValue(encoded, skipInputValidation: true);
            json.WriteEndArray();
            json.WriteEndObject();
        }
        if (plain.Length > Decode.MostInflated) return null;
        using var zipped = new MemoryStream();
        using (var gzip = new GZipStream(zipped, CompressionLevel.Fastest, leaveOpen: true)) plain.WriteTo(gzip);
        return zipped.ToArray();
    }
}
