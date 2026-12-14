namespace Cortad;

/// <summary>One request the app served, or one model call made outside any.</summary>
internal sealed class Turn
{
    public const int MostDelivered = 128 << 10;
    public const int MostBody = 256 << 10;
    const int MostCalls = 64;
    const int MostSteps = 200;

    // A request that stays open has served one turn once its model calls have been quiet this long.
    const long QuietMs = 10_000;

    /// <summary>A turn whose calls are still open goes anyway once they have been quiet this long.</summary>
    internal static TimeSpan LateCalls = TimeSpan.FromSeconds(30);

    public readonly object Gate = new();
    public string Id = "";
    public readonly long Start = Clock.Now();
    public long End;
    public string User = "", UserSource = "", Conversation = "", ConversationSource = "", Visit = "";
    public int Status;
    public bool Aborted;
    public Problem? Failure;
    public readonly List<Call> Calls = [];
    public readonly List<Step> Steps = [];
    public readonly ByteBuffer Delivered = new();
    public readonly ByteBuffer Body = new();
    public string DeliveredType = "";
    public byte[]? Encoded;

    /// <summary>What the request carried, kept to read who and which conversation when the turn is encoded.</summary>
    public RequestFacts? Facts;

    int _pending;
    Timer? _late;
    bool _closed, _queued, _upgraded;
    long _lastEnded;
    long _active = Environment.TickCount64;
    volatile bool _answering;
    HiddenWords? _hidden;

    /// <summary>
    /// A model call made outside any request is a turn of its own, and so is one its request's turn can no
    /// longer take, which keeps that request's hidden words.
    /// </summary>
    public static Turn Standalone(Turn? request = null) => new() { _closed = true, _hidden = request?.Hidden() };

    /// <summary>True once a model call began, which is when what the app writes starts to be kept.</summary>
    public bool Answering => _answering;

    public bool Begin(Call call)
    {
        lock (Gate)
        {
            if (_queued || Calls.Count >= MostCalls) return false;
            Calls.Add(call);
            _pending++;
            _answering = true;
            Touch();
            if (_closed) ArmLate();
            return true;
        }
    }

    /// <summary>A call of this turn moved bytes: it is not quiet.</summary>
    public void Touch() => Volatile.Write(ref _active, Environment.TickCount64);

    public void CallEnded()
    {
        bool ready;
        lock (Gate)
        {
            _pending--;
            _lastEnded = Environment.TickCount64;
            ready = Ready();
            if (ready && End == 0) End = Clock.Now();
        }
        if (ready) Enqueue();
    }

    public void AddStep(Step step)
    {
        lock (Gate)
        {
            if (!_queued && Steps.Count < MostSteps) Steps.Add(step);
        }
    }

    /// <summary>
    /// Words masked anywhere in this request's turns. Null once the request is over: its turn is queued and
    /// no socket is open on it. Otherwise whether every phrase fit.
    /// </summary>
    public bool? Hide(IEnumerable<string?> phrases)
    {
        HiddenWords words;
        bool over;
        lock (Gate)
        {
            words = _hidden ??= new();
            over = _queued && !_upgraded;
        }
        var fit = words.Add(phrases);
        return over ? null : fit;
    }

    /// <summary>The words hidden for this turn's request as they stand now.</summary>
    public string[]? HiddenNow()
    {
        lock (Gate) return _hidden?.Copy();
    }

    HiddenWords Hidden()
    {
        lock (Gate) return _hidden ??= new();
    }

    /// <summary>The request became a socket: its turn ends here, and each call on the socket is a turn of its own.</summary>
    public void Upgrade()
    {
        lock (Gate) _upgraded = true;
        Close();
    }

    /// <summary>Keeps what the app wrote to the person once the turn's first model call began.</summary>
    public void Deliver(ReadOnlySpan<byte> bytes, string type)
    {
        if (!_answering) return;
        lock (Gate)
        {
            if (_queued) return;
            if (DeliveredType.Length == 0) DeliveredType = type;
            Delivered.Add(bytes, MostDelivered);
        }
    }

    /// <summary>Ends the turn. It goes once its calls have, or a little after, and a turn that called no model is let go.</summary>
    public void Close()
    {
        bool ready;
        lock (Gate)
        {
            if (_closed) return;
            _closed = true;
            End = Clock.Now();
            if (Calls.Count == 0)
            {
                _queued = true;
                Delivered.Take();
                Body.Take();
                return;
            }
            ready = Ready();
            if (!ready && _pending > 0) ArmLate();
        }
        if (ready) Enqueue();
    }

    /// <summary>The turn while it can take another call: not full, not done, not long quiet.</summary>
    public Turn? Live()
    {
        lock (Gate)
        {
            var stale = _pending == 0 && Calls.Count > 0 && Environment.TickCount64 - _lastEnded > QuietMs;
            return _queued || Calls.Count >= MostCalls || stale ? null : this;
        }
    }

    /// <summary>Gives back every byte the turn held, unsent.</summary>
    public void Release()
    {
        Call[] calls;
        lock (Gate)
        {
            Delivered.Take();
            Body.Take();
            Facts = null;
            calls = [.. Calls];
        }
        foreach (var call in calls)
        {
            lock (call.Gate)
            {
                call.Taken = true;
                call.Sent.Take();
                call.Got.Take();
            }
        }
    }

    bool Ready()
    {
        if (!_closed || _pending > 0 || _queued) return false;
        _queued = true;
        return true;
    }

    // Its owner holds the gate.
    void ArmLate() => _late ??= new Timer(_ => SendLate(), null, LateCalls, Timeout.InfiniteTimeSpan);

    void SendLate()
    {
        lock (Gate)
        {
            var quiet = TimeSpan.FromMilliseconds(Environment.TickCount64 - Volatile.Read(ref _active));
            if (!_queued && quiet < LateCalls)
            {
                _late?.Change(LateCalls - quiet, Timeout.InfiniteTimeSpan);
                return;
            }
            _late?.Dispose();
            _late = null;
            if (_queued) return;
            _queued = true;
        }
        Enqueue();
    }

    void Enqueue()
    {
        if (Runtime.Wire is { } wire) wire.Push(this);
        else Release();
    }
}
