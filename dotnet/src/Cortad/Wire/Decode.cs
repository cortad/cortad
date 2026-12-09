using System.IO.Compression;
using System.Runtime.InteropServices;

namespace Cortad;

/// <summary>A body the app received compressed, decompressed within the limit.</summary>
internal static class Decode
{
    /// <summary>A batch is at most this much unpacked.</summary>
    public const int MostInflated = 16 << 20;

    /// <summary>The body in plain bytes; one in an encoding that cannot be read goes as nothing.</summary>
    public static ReadOnlyMemory<byte> Body(ReadOnlyMemory<byte> bytes, string encoding)
    {
        var steps = encoding.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        for (var i = steps.Length - 1; i >= 0; i--)
        {
            bytes = Undo(bytes, steps[i].ToLowerInvariant());
            if (bytes.IsEmpty) break;
        }
        return bytes;
    }

    static ReadOnlyMemory<byte> Undo(ReadOnlyMemory<byte> bytes, string encoding) => encoding switch
    {
        "identity" => bytes,
        "gzip" or "x-gzip" => Inflate(bytes, s => new GZipStream(s, CompressionMode.Decompress)),
        "deflate" => Inflate(bytes, s => new ZLibStream(s, CompressionMode.Decompress)) is { IsEmpty: false } zlib
            ? zlib
            : Inflate(bytes, s => new DeflateStream(s, CompressionMode.Decompress)),
        "br" => Inflate(bytes, s => new BrotliStream(s, CompressionMode.Decompress)),
        _ => default,
    };

    // A body cut short at the keeping limit ends in an error; what was read before it is kept.
    static ReadOnlyMemory<byte> Inflate(ReadOnlyMemory<byte> bytes, Func<Stream, Stream> open)
    {
        using var input = MemoryMarshal.TryGetArray(bytes, out var held)
            ? new MemoryStream(held.Array!, held.Offset, held.Count, writable: false)
            : new MemoryStream(bytes.ToArray(), writable: false);
        using var stream = open(input);
        using var output = new MemoryStream();
        var chunk = new byte[8192];
        try
        {
            int n;
            while (output.Length < MostInflated && (n = stream.Read(chunk, 0, chunk.Length)) > 0) output.Write(chunk, 0, n);
        }
        catch (Exception e) when (e is InvalidDataException or IOException) { }
        return output.ToArray();
    }
}
