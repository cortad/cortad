using Microsoft.AspNetCore.Http.Features;

namespace Cortad;

/// <summary>
/// The server's own upgrade feature, passed through. A request that becomes a WebSocket is no longer
/// one turn: it ends here, and each model call made on the socket is a turn of its own, as Go
/// treats a hijacked connection.
/// </summary>
internal sealed class TurnUpgrade(IHttpUpgradeFeature inner, Turn turn) : IHttpUpgradeFeature
{
    public bool IsUpgradableRequest => inner.IsUpgradableRequest;

    public Task<Stream> UpgradeAsync()
    {
        turn.Upgrade();
        return inner.UpgradeAsync();
    }
}

/// <summary>The same for a WebSocket over HTTP/2, which the server hands over through its extended CONNECT feature.</summary>
internal sealed class TurnConnect(IHttpExtendedConnectFeature inner, Turn turn) : IHttpExtendedConnectFeature
{
    public bool IsExtendedConnect => inner.IsExtendedConnect;

    public string? Protocol => inner.Protocol;

    public ValueTask<Stream> AcceptAsync()
    {
        turn.Upgrade();
        return inner.AcceptAsync();
    }
}
