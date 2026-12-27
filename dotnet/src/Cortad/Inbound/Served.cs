using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Primitives;

namespace Cortad;

/// <summary>A request the app serves, from its first byte to its last: one turn.</summary>
internal static class Served
{
    public static void Open(HttpContext http)
    {
        var turn = new Turn();
        Ambient.Current = turn;
        if (http.Features.Get<IHttpResponseBodyFeature>() is { } body)
        {
            http.Features.Set<IHttpResponseBodyFeature>(new TurnBody(body, turn, http.Response.Headers));
        }
        if (http.Features.Get<IHttpUpgradeFeature>() is { } upgrade)
        {
            http.Features.Set<IHttpUpgradeFeature>(new TurnUpgrade(upgrade, turn));
        }
        if (http.Features.Get<IHttpExtendedConnectFeature>() is { } connect)
        {
            http.Features.Set<IHttpExtendedConnectFeature>(new TurnConnect(connect, turn));
        }
        var request = http.Request;
        if (request.Body is { } input && request.ContentType?.Contains("json", StringComparison.OrdinalIgnoreCase) == true
            && !(request.ContentLength > Turn.MostBody))
        {
            request.Body = new ReadTap(input, new RequestBody(turn));
        }
    }

    /// <summary>Ends the turn of this request: how it ended, who asked, which conversation, and what they received.</summary>
    public static void Settle(HttpContext http, Exception? error)
    {
        if (Ambient.Current is not { } turn) return;
        Ambient.Current = null;
        try
        {
            Describe(turn, http, error);
        }
        finally
        {
            turn.Close();
        }
    }

    static void Describe(Turn turn, HttpContext http, Exception? error)
    {
        lock (turn.Gate)
        {
            if (turn.Calls.Count == 0) return;
        }
        var request = http.Request;
        var response = http.Response;
        lock (turn.Gate)
        {
            turn.Status = error is not null && !response.HasStarted ? StatusCodes.Status500InternalServerError : response.StatusCode;
            turn.Aborted = error is null && http.RequestAborted.IsCancellationRequested;
            if (error is not null) turn.Failure = new Problem(error.GetType().Name, error.Message);
        }
        turn.Facts = Facts(request);
    }

    // Everything the ids are read from, copied now: the request's objects are reused once it ends.
    // The body is already in the turn, and the ids are read from it with the rest, off this thread.
    static RequestFacts Facts(HttpRequest request)
    {
        var query = new Dictionary<string, string>();
        foreach (var key in Infer.ConversationKeys)
        {
            if (request.Query.TryGetValue(key, out var values) && values.Count > 0 && values[0] is { } first) query[key] = first;
        }
        return new RequestFacts
        {
            SignedIn = SignedIn(request.HttpContext.User),
            UserHeader = Runtime.Wire?.UserHeader is { } header ? Only(request.Headers[header]) : null,
            Cookie = First(request.Headers.Cookie),
            VisitHeader = First(request.Headers["X-Cortad-Visit"]),
            ContentLanguage = First(request.Headers.ContentLanguage),
            SecFetchSite = Only(request.Headers["Sec-Fetch-Site"]),
            Path = request.Path.Value ?? "",
            Query = query.GetValueOrDefault,
        };
    }

    static string? First(StringValues values) => values.Count > 0 ? values[0] : null;

    // The named header sent more than once names no one: a gateway that appends leaves the client's
    // copy ahead of its own.
    static string? Only(StringValues values) => values.Count == 1 ? values[0] : null;

    // The user the app's own authentication already put on the request, by its id claim only. Under cookie
    // auth the name is often a display name, which two different people can share.
    static string? SignedIn(ClaimsPrincipal user) =>
        user.Identity?.IsAuthenticated == true
            ? user.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? user.FindFirst("sub")?.Value
            : null;
}
