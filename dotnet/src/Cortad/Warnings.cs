using System.Collections.Concurrent;

namespace Cortad;

/// <summary>Everything Cortad has to say goes to stderr once, and never as an exception into the app.</summary>
internal static class Warnings
{
    static readonly ConcurrentDictionary<string, bool> Said = new();

    public static void Once(string kind, string message)
    {
        if (Said.TryAdd(kind, true)) Console.Error.WriteLine("cortad: " + message);
    }

    /// <summary>
    /// Keeps a fault of Cortad's own out of the app: the part it happened in stops watching and says
    /// so once, and the app's work goes on as if Cortad were not there.
    /// </summary>
    public static void Fault(Switch off, Exception fault)
    {
        off.Trip();
        Once(off.What, $"Deming stopped {off.What} ({fault.GetType().Name}: {fault.Message}); the app goes on as it would without it.");
    }

    public static void Forget() => Said.Clear();
}

/// <summary>A part of Cortad that stays off once it has failed.</summary>
internal sealed class Switch(string what)
{
    volatile bool _off;

    /// <summary>What this switch keeps going, as the warning names it: a phrase that follows "stopped".</summary>
    public string What => what;

    public bool IsOff => _off;

    public void Trip() => _off = true;

    public void Reset() => _off = false;
}
