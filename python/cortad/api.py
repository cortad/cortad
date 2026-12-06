"""Where the commands talk to Cortad, and the setup session describe, send and verify share, as
js/api.mjs."""

import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime
from urllib.parse import urlsplit

from .origin import cortad_api
from .version import VERSION

DIR = ".cortad"
_TIMEOUT_S = 30


class Stop(Exception):
    def __init__(self, key, **vars):
        super().__init__(key)
        self.key, self.vars = key, vars


def api_of(url=None):
    """CORTAD_URL points a review or staging copy at the commands."""
    api = cortad_api(url)
    if api is None:
        raise Stop("notOurs", host=urlsplit(url).netloc or url)
    return api


def post(api, path, body, token=None):
    headers = {"content-type": "application/json", "user-agent": f"cortad/{VERSION} python"}
    if token:
        headers["authorization"] = f"Bearer {token}"
    request = urllib.request.Request(f"{api}{path}", data=json.dumps(body, ensure_ascii=False).encode("utf-8"), method="POST", headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=_TIMEOUT_S) as res:
            return _json(res.read())
    except urllib.error.HTTPError as e:
        data = _json(e.read())
        if e.code == 401:
            raise Stop("expired" if path == "/v1/setup/session" else "sessionExpired") from None
        raise Stop("refused", status=e.code, reason=data.get("error") if isinstance(data.get("error"), str) else e.reason) from None
    except (urllib.error.URLError, OSError) as e:
        raise Stop("unreachable", reason=type(getattr(e, "reason", e)).__name__) from None


def _json(raw):
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def write_private(root, name, text):
    folder = os.path.join(root, DIR)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    with open(os.path.join(folder, ".gitignore"), "w", encoding="utf-8") as f:
        f.write("*\n")
    path = os.path.join(folder, name)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    os.chmod(path, 0o600)


def read_session(root):
    try:
        with open(os.path.join(root, DIR, "session.json"), encoding="utf-8") as f:
            s = json.load(f)
    except (OSError, ValueError):
        raise Stop("session") from None
    if not isinstance(s, dict) or not isinstance(s.get("session"), str) or not isinstance(s.get("api"), str):
        raise Stop("session")
    try:
        expires = datetime.fromisoformat(str(s.get("expires")).replace("Z", "+00:00")).timestamp()
    except ValueError:
        expires = 0
    if expires <= time.time():
        raise Stop("sessionExpired")
    api_of(s["api"].removesuffix("/api"))
    return s


def open_session(root, api, code):
    """Trades the setup code for a setup session, which reaches only the setup routes and lasts a day,
    so the time spent reading and editing the preview never runs a code out."""
    s = post(api, "/v1/setup/session", {"code": code})
    if not isinstance(s.get("session"), str):
        raise Stop("refused", status=200, reason="no session in the answer")
    write_private(root, "session.json", json.dumps({"api": api, "session": s["session"], "expires": s.get("expires")}, indent=2) + "\n")
    return s
