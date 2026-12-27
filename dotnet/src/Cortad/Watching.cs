using System.Diagnostics;

namespace Cortad;

/// <summary>
/// Joins the two listeners the framework offers to Cortad's observers, as they appear: every
/// HttpClient's, and ASP.NET Core's. A listener that never appears (an app with no web server) costs
/// nothing, and no ASP.NET Core type is touched until its listener does.
/// </summary>
internal static class Watching
{
    public static readonly Switch Outbound = new("watching outbound requests");
    public static readonly Switch Inbound = new("watching incoming requests");
    public static readonly Switch Sending = new("sending turns");

    static readonly object Sync = new();
    static readonly List<IDisposable> Subscriptions = [];
    static bool _begun;

    public static void Begin()
    {
        lock (Sync)
        {
            if (_begun) return;
            _begun = true;
        }
        // Not under the lock: the framework calls back into Subscribe from whichever thread makes a listener.
        var all = DiagnosticListener.AllListeners.Subscribe(new Listeners());
        lock (Sync) Subscriptions.Add(all);
    }

    /// <summary>Stops watching, as before Start; for tests that measure the app without Cortad.</summary>
    public static void End()
    {
        List<IDisposable> ended;
        lock (Sync)
        {
            ended = [.. Subscriptions];
            Subscriptions.Clear();
            _begun = false;
        }
        foreach (var subscription in ended) subscription.Dispose();
    }

    public static void Reset()
    {
        Outbound.Reset();
        Inbound.Reset();
        Sending.Reset();
        OutboundObserver.Reset();
        Traits.Reset();
    }

    static void Subscribe(DiagnosticListener listener)
    {
        lock (Sync)
        {
            if (!_begun) return;
        }
        IDisposable? subscription = listener.Name switch
        {
            "HttpHandlerDiagnosticListener" => listener.Subscribe(new OutboundObserver(), OutboundObserver.Wants),
            "Microsoft.AspNetCore" => listener.Subscribe(new InboundObserver(), InboundObserver.Wants),
            _ => null,
        };
        if (subscription is null) return;
        lock (Sync) Subscriptions.Add(subscription);
    }

    sealed class Listeners : IObserver<DiagnosticListener>
    {
        public void OnNext(DiagnosticListener listener)
        {
            try { Subscribe(listener); }
            catch (Exception e) { Warnings.Fault(Outbound, e); }
        }

        public void OnCompleted()
        {
        }

        public void OnError(Exception error)
        {
        }
    }
}
