namespace Cortad;

/// <summary>
/// The words Deming.Hide named for one request, shared by its turn and every turn of its own a call in
/// that request makes: a socket's, or one past the turn's limits. They stay in the process and never
/// leave it.
/// </summary>
internal sealed class HiddenWords
{
    readonly HashSet<string> _words = new(StringComparer.Ordinal);

    /// <summary>False when a phrase did not fit.</summary>
    public bool Add(IEnumerable<string?> phrases)
    {
        lock (_words) return Health.Hide(_words, phrases);
    }

    /// <summary>The words as they stand now, for a turn being encoded.</summary>
    public string[] Copy()
    {
        lock (_words) return [.. _words];
    }
}
