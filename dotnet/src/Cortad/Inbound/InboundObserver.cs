using Microsoft.AspNetCore.Http;

namespace Cortad;

/// <summary>
/// The requests the app serves: ASP.NET Core's hosting tells the listener "Microsoft.AspNetCore" when
/// a request begins and ends, on the thread that goes on to run the app's handler, so the turn opened
/// there is the one the handler's async flow carries.
/// </summary>
internal sealed class InboundObserver : IObserver<KeyValuePair<string, object?>>
{
    const string Begin = "Microsoft.AspNetCore.Hosting.BeginRequest";
    const string End = "Microsoft.AspNetCore.Hosting.EndRequest";
    const string Unhandled = "Microsoft.AspNetCore.Hosting.UnhandledException";

    readonly PayloadProperty<HttpContext> _context = new("httpContext");
    readonly PayloadProperty<Exception> _exception = new("exception");

    public static bool Wants(string name, object? first, object? second) => name is Begin or End or Unhandled;

    public void OnNext(KeyValuePair<string, object?> notice)
    {
        if (Watching.Inbound.IsOff || notice.Value is not { } payload) return;
        try
        {
            switch (notice.Key)
            {
                case Begin when Runtime.On && _context.Read(payload) is { } http: Served.Open(http); break;
                case End when _context.Read(payload) is { } http: Served.Settle(http, null); break;
                case Unhandled when _context.Read(payload) is { } http: Served.Settle(http, _exception.Read(payload)); break;
            }
        }
        catch (Exception e)
        {
            Warnings.Fault(Watching.Inbound, e);
        }
    }

    public void OnCompleted()
    {
    }

    public void OnError(Exception error)
    {
    }
}
