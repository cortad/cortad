using System.Collections.Concurrent;

namespace Cortad;

/// <summary>
/// Every HttpClient in the process, with no handler of ours: the framework tells the listener
/// "HttpHandlerDiagnosticListener" when a request is about to go out, when its response has come back
/// and when it failed. The request and response events of the older pair are used, not the activity's
/// Start and Stop: those exist only while .NET starts an Activity, and starting one adds a traceparent
/// header to calls the app made outside any, which would change what the app sends.
/// </summary>
internal sealed class OutboundObserver : IObserver<KeyValuePair<string, object?>>
{
    const string RequestEvent = "System.Net.Http.Request";
    const string ResponseEvent = "System.Net.Http.Response";
    const string ExceptionEvent = "System.Net.Http.Exception";

    // ponytail: a request whose response event never comes stays here; past this the newest go unwatched.
    const int MostWatched = 10_000;

    static readonly ConcurrentDictionary<Guid, Watch> Watched = new();
    static readonly System.Runtime.CompilerServices.ConditionalWeakTable<HttpRequestMessage, Watch> ByRequest = new();
    static int _outstanding;

    readonly PayloadProperty<HttpRequestMessage> _request = new("Request");
    readonly PayloadProperty<Guid?> _id = new("LoggingRequestId");
    readonly PayloadProperty<HttpResponseMessage> _response = new("Response");
    readonly PayloadProperty<TaskStatus?> _status = new("RequestTaskStatus");
    readonly PayloadProperty<Exception> _exception = new("Exception");
    readonly PayloadProperty<HttpRequestMessage> _failedRequest = new("Request");

    public static bool Wants(string name, object? first, object? second) => name is RequestEvent or ResponseEvent or ExceptionEvent;

    public static void Reset()
    {
        Watched.Clear();
        Interlocked.Exchange(ref _outstanding, 0);
    }

    public void OnNext(KeyValuePair<string, object?> notice)
    {
        if (Watching.Outbound.IsOff || notice.Value is not { } payload) return;
        try
        {
            switch (notice.Key)
            {
                case RequestEvent: Sending(payload); break;
                case ResponseEvent: Answered(payload); break;
                case ExceptionEvent: Failed(payload); break;
            }
        }
        catch (Exception e)
        {
            Warnings.Fault(Watching.Outbound, e);
        }
    }

    public void OnCompleted()
    {
    }

    public void OnError(Exception error)
    {
    }

    void Sending(object payload)
    {
        if (!Runtime.On || _request.Read(payload) is not { RequestUri: { } uri } request) return;
        var model = request.Method == HttpMethod.Post && ModelPaths.IsModel(uri.AbsolutePath, uri.Authority);
        if (Ambient.For(model) is not { } turn || _id.Read(payload) is not { } id || Volatile.Read(ref _outstanding) >= MostWatched) return;
        Call? call = null;
        if (model)
        {
            call = new Call(uri.Authority, uri.AbsolutePath);
            if (!turn.Begin(call)) return;
        }
        var watch = new Watch(turn, call, request.Method.Method, uri.Authority, uri.AbsolutePath);
        if (call is not null) Wrap(request, call, watch);
        Watched[id] = watch;
        Interlocked.Increment(ref _outstanding);
    }

    static void Wrap(HttpRequestMessage request, Call call, Watch watch)
    {
        ByRequest.AddOrUpdate(request, watch);
        switch (request.Content)
        {
            case SendContent sent: sent.Rebind(call); break;
            case { } content: request.Content = new SendContent(content, call); break;
        }
    }

    void Answered(object payload)
    {
        if (Volatile.Read(ref _outstanding) == 0 || _id.Read(payload) is not { } id || !Watched.TryRemove(id, out var watch)) return;
        Interlocked.Decrement(ref _outstanding);
        watch.Answered(_response.Read(payload), _status.Read(payload) ?? TaskStatus.RanToCompletion);
    }

    void Failed(object payload)
    {
        if (Volatile.Read(ref _outstanding) == 0 || _failedRequest.Read(payload) is not { } request) return;
        if (ByRequest.TryGetValue(request, out var watch)) watch.Fault = _exception.Read(payload);
    }
}
