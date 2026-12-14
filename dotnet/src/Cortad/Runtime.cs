namespace Cortad;

/// <summary>
/// Whether Deming is on: the way out, once there is a valid key and a valid address. A missing key is
/// looked for again a second later, so an app that loads its .env after starting is still seen; a
/// wrong key or address is said once and stays off.
/// </summary>
internal static class Runtime
{
    const long LookEveryMs = 1000;

    static readonly object Sync = new();
    static volatile Wire? _wire;
    static volatile bool _refused;
    static long _lookAt;

    public static Wire? Wire => _wire ?? Open();

    public static bool On => Wire is not null;

    /// <summary>The key was refused by Cortad, or is not one: Deming stays off until the app restarts.</summary>
    public static void Refuse(string why)
    {
        _refused = true;
        Warnings.Once(why, why);
    }

    public static void Lose(Wire wire)
    {
        Refuse("the API key was refused, so Deming is off until the app restarts with a valid CORTAD_API_KEY.");
        lock (Sync)
        {
            if (ReferenceEquals(_wire, wire)) _wire = null;
        }
        wire.Discard();
    }

    /// <summary>Puts the runtime back as a process starts, between tests.</summary>
    public static void Reset()
    {
        lock (Sync)
        {
            _wire?.Discard();
            _wire = null;
            _refused = false;
            Volatile.Write(ref _lookAt, 0);
        }
        Warnings.Forget();
        Watching.Reset();
    }

    static Wire? Open()
    {
        if (_refused || Environment.TickCount64 < Volatile.Read(ref _lookAt)) return null;
        lock (Sync)
        {
            if (_wire is not null) return _wire;
            if (_refused || Environment.TickCount64 < Volatile.Read(ref _lookAt)) return null;
            Volatile.Write(ref _lookAt, Environment.TickCount64 + LookEveryMs);
            var key = Settings.Key;
            if (key.Length == 0 || Settings.Disabled) return null;
            if (!Settings.IsCortadKey(key))
            {
                Refuse("CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.");
                return null;
            }
            var api = Settings.ApiOf(Environment.GetEnvironmentVariable("CORTAD_URL"));
            if (api is null)
            {
                Refuse("CORTAD_URL is not Cortad, so Deming is off.");
                return null;
            }
            return _wire = new Wire(api + "/v1/turns", key, Settings.Release(), Settings.UserHeader(), Settings.Health());
        }
    }
}
