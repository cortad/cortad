using System.Security.Cryptography;
using System.Text;

namespace Cortad;

/// <summary>
/// What the key gives each request: its id, a time, a nonce used once and an HMAC over them and the
/// body, keyed with the key's SHA-256, which is all Cortad stores. The key never leaves.
/// </summary>
internal static class Signer
{
    const string Version = "1";

    public static void Sign(HttpRequestMessage request, string key, ReadOnlySpan<byte> body)
    {
        var secret = Encoding.ASCII.GetBytes(Hex.Lower(SHA256.HashData(Encoding.UTF8.GetBytes(key))));
        var nonce = Hex.Lower(RandomNumberGenerator.GetBytes(16));
        var timestamp = Clock.Now().ToString(System.Globalization.CultureInfo.InvariantCulture);
        var signed = $"v{Version}.{timestamp}.{nonce}.{Hex.Lower(SHA256.HashData(body))}";
        var signature = Hex.Lower(HMACSHA256.HashData(secret, Encoding.UTF8.GetBytes(signed)));
        request.Headers.Add("X-Cortad-Key", key[..(Settings.KeyPrefix.Length + 8)]);
        request.Headers.Add("X-Cortad-Timestamp", timestamp);
        request.Headers.Add("X-Cortad-Nonce", nonce);
        request.Headers.Add("X-Cortad-Signature", $"v{Version}={signature}");
    }
}
