"""Cortad, or this machine for a review copy. Anything else is refused, so an env var can never send
a preview or a conversation somewhere else."""

from urllib.parse import urlsplit

_LOCAL = {"localhost", "127.0.0.1", "::1"}


def cortad_api(url=None):
    url = url or "https://cortad.com"
    try:
        u = urlsplit(url)
        host = u.hostname or ""
        u.port
    except ValueError:
        return None
    ours = u.scheme == "https" and (host == "cortad.com" or host.endswith(".cortad.com"))
    if not (ours or (host in _LOCAL and u.scheme in ("http", "https"))):
        return None
    return f"{u.scheme}://{u.netloc}/api"
