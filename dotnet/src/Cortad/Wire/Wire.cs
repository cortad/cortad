namespace Cortad;

/// <summary>
/// The way out of the app: finished turns wait in a bounded queue and a thread of Cortad's own
/// encodes, gzips, signs and posts them in batches. No request waits for it, and a refusal or an
/// outage costs the app nothing but the turns dropped.
/// </summary>
internal sealed class Wire
{
    const int BatchTurns = 50;
    const int MostQueued = 10_000;
    const int Attempts = 5;
    static readonly TimeSpan MostBackoff = TimeSpan.FromMinutes(1);

    /// <summary>How long a finished turn waits for others to go with it.</summary>
    internal static TimeSpan Idle = TimeSpan.FromSeconds(1);

    /// <summary>The first retry waits this, and each after it twice the one before.</summary>
    internal static TimeSpan BackoffUnit = TimeSpan.FromSeconds(1);

    readonly Delivery _delivery;
    readonly AutoResetEvent _wake = new(false);
    readonly ManualResetEventSlim _hurry = new(false);
    readonly object _gate = new();
    readonly List<Turn> _queue = [];
    int _dropped;
    int _inFlight;
    bool _running, _stopped;
    TaskCompletionSource? _settled;

    public Wire(string endpoint, string key, string release, string? userHeader = null, bool health = false)
    {
        _delivery = new Delivery(endpoint, key, release, health);
        UserHeader = userHeader;
    }

    /// <summary>The header CORTAD_USER_HEADER names, read for the person of each request.</summary>
    public string? UserHeader { get; }

    public void Push(Turn turn)
    {
        lock (_gate)
        {
            if (_stopped || Watching.Sending.IsOff)
            {
                turn.Release();
                return;
            }
            _queue.Add(turn);
            while (_queue.Count > MostQueued)
            {
                _queue[0].Release();
                _queue.RemoveAt(0);
                _dropped++;
            }
        }
        Wake();
    }

    /// <summary>Sends every finished turn now and returns when they have gone or the token is done.</summary>
    public Task FlushAsync(CancellationToken cancellation)
    {
        Task settled;
        lock (_gate)
        {
            if (_queue.Count == 0 && _inFlight == 0) return Task.CompletedTask;
            _settled ??= new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            settled = _settled.Task;
        }
        _hurry.Set();
        Wake();
        return settled.WaitAsync(cancellation);
    }

    /// <summary>Stops, giving back what is still waiting, unsent.</summary>
    public void Discard()
    {
        List<Turn> waiting;
        lock (_gate)
        {
            _stopped = true;
            waiting = [.. _queue];
            _queue.Clear();
        }
        foreach (var turn in waiting) turn.Release();
        _wake.Set();
    }

    void Wake()
    {
        lock (_gate)
        {
            if (!_running)
            {
                _running = true;
                // The thread must not inherit the request's flow: its own posts are not the app's calls.
                using (ExecutionContext.SuppressFlow()) new Thread(Run) { IsBackground = true, Name = "cortad-wire" }.Start();
            }
        }
        _wake.Set();
    }

    void Run()
    {
        var backoff = TimeSpan.Zero;
        var failures = 0;
        while (true)
        {
            _wake.WaitOne();
            if (backoff > TimeSpan.Zero) Thread.Sleep(backoff);
            else _hurry.Wait(Idle);
            while (Next(out var dropped) is { } batch)
            {
                var outcome = Send(batch, dropped, out var taken);
                if (outcome == Outcome.Retry && ++failures < Attempts)
                {
                    Requeue(batch, 0);
                    backoff = Backoff(failures);
                    Wake();
                    break;
                }
                if (outcome == Outcome.Sent) Delivered(dropped);
                else Dropped(batch, taken);
                Requeue(batch, taken);
                backoff = TimeSpan.Zero;
                failures = 0;
            }
            if (Settled()) return;
        }
    }

    /// <summary>How long to wait after the nth failure in a row: the unit, then double, up to a minute.</summary>
    internal static TimeSpan Backoff(int failures) =>
        TimeSpan.FromTicks(Math.Min(MostBackoff.Ticks, BackoffUnit.Ticks << Math.Min(failures - 1, 16)));

    // A fault in encoding or signing is Cortad's own: the batch is dropped and sending stops, with
    // one warning, and the app goes on. The thread must never die with the app's process under it.
    Outcome Send(List<Turn> batch, int dropped, out int taken)
    {
        taken = batch.Count;
        if (Watching.Sending.IsOff) return Outcome.Drop;
        try
        {
            return _delivery.Post(batch, dropped, out taken);
        }
        catch (Exception e)
        {
            taken = batch.Count;
            Warnings.Fault(Watching.Sending, e);
            return Outcome.Drop;
        }
    }

    List<Turn>? Next(out int dropped)
    {
        lock (_gate)
        {
            dropped = _dropped;
            var n = Math.Min(BatchTurns, _queue.Count);
            if (n == 0) return null;
            var batch = _queue.GetRange(0, n);
            _queue.RemoveRange(0, n);
            _inFlight = n;
            return batch;
        }
    }

    // What the batch did not carry goes back to the front of the queue.
    void Requeue(List<Turn> batch, int from)
    {
        var back = batch.GetRange(from, batch.Count - from);
        lock (_gate)
        {
            _inFlight = 0;
            if (!_stopped)
            {
                _queue.InsertRange(0, back);
                return;
            }
        }
        foreach (var turn in back) turn.Release();
    }

    void Delivered(int counted)
    {
        lock (_gate) _dropped = Math.Max(0, _dropped - counted);
    }

    void Dropped(List<Turn> batch, int taken)
    {
        lock (_gate) _dropped += taken;
        foreach (var turn in batch.Take(taken)) turn.Release();
    }

    // True when the wire has been discarded and its thread is done.
    bool Settled()
    {
        lock (_gate)
        {
            if (_queue.Count == 0 && _inFlight == 0 && _settled is { } settled)
            {
                _settled = null;
                _hurry.Reset();
                settled.TrySetResult();
            }
            return _stopped;
        }
    }
}
