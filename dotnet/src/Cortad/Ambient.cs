namespace Cortad;

/// <summary>The turn the code running now belongs to, carried along the app's own async flow.</summary>
internal static class Ambient
{
    static readonly AsyncLocal<Turn?> Open = new();

    public static Turn? Current
    {
        get => Open.Value;
        set => Open.Value = value;
    }

    /// <summary>The current turn if it can take another call; for a model call, a turn of its own when there is none.</summary>
    public static Turn? For(bool model) => Open.Value?.Live() ?? (model ? Turn.Standalone() : null);
}
