namespace Cortad;

/// <summary>Bytes kept up to the buffer's own limit and the process's, remembering that it stopped. Its owner locks.</summary>
internal sealed class ByteBuffer
{
    /// <summary>Every buffer's bytes waiting to go, together, up to this.</summary>
    public const long MostHeld = 64L << 20;

    static long _held;

    byte[] _bytes = [];
    int _length;

    public static long Held => Interlocked.Read(ref _held);

    public bool Cut { get; private set; }

    public int Length => _length;

    public void Add(ReadOnlySpan<byte> bytes, int most)
    {
        if (bytes.IsEmpty) return;
        var room = most - _length;
        if (room <= 0)
        {
            Cut = true;
            return;
        }
        if (bytes.Length > room)
        {
            bytes = bytes[..room];
            Cut = true;
        }
        if (Interlocked.Add(ref _held, bytes.Length) > MostHeld)
        {
            Interlocked.Add(ref _held, -bytes.Length);
            Cut = true;
            return;
        }
        if (_length + bytes.Length > _bytes.Length) Array.Resize(ref _bytes, Math.Min(most, Math.Max(_length + bytes.Length, _bytes.Length * 2)));
        bytes.CopyTo(_bytes.AsSpan(_length));
        _length += bytes.Length;
    }

    public ReadOnlySpan<byte> Peek() => _bytes.AsSpan(0, _length);

    /// <summary>Hands the bytes over and gives their room back.</summary>
    public ReadOnlyMemory<byte> Take()
    {
        var taken = _bytes.AsMemory(0, _length);
        Interlocked.Add(ref _held, -_length);
        _bytes = [];
        _length = 0;
        return taken;
    }
}
