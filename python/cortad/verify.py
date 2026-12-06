"""verify: the Deming lines in this project, and one sample turn sent through the runtime's own
transport, so Cortad marks the app's step done. As js/verify.mjs."""

import re
import time
import uuid

from .api import Stop, _json, read_session
from .files import allowed, ext_of, list_files, read_text
from .rules import family
from .version import VERSION
from .wire import bearer, deliver

_LINES = re.compile(r"\bdeming\.(begin|wrap|otlp|signal|identify|flush)\s*\(|cortad\.com/api/v1/(traces|turns)\b")


def verify(root):
    session = read_session(root)
    lines = _deming(root)
    if not lines:
        raise Stop("noLines")
    t = round(time.time() * 1000)
    turn = {"id": str(uuid.uuid4()), "conversation": "cortad-verify", "user": "cortad-verify", "start": t, "end": t,
            "input": "Sample turn from cortad verify.", "output": "Received.", "calls": [], "tool_calls": []}
    try:
        status, _, raw = deliver(f"{session['api']}/v1/setup/verify", bearer(session["session"]), {"sdk": f"cortad-python/{VERSION}", "lines": lines, "turns": [turn]})
    except OSError as e:
        raise Stop("unreachable", reason=type(getattr(e, "reason", e)).__name__) from None
    if status == 401:
        raise Stop("sessionExpired")
    if not 200 <= status < 300:
        error = _json(raw).get("error")
        raise Stop("refused", status=status, reason=error if isinstance(error, str) else f"HTTP {status}")
    return {"lines": lines}


def _deming(root):
    found = []
    for path in list_files(root):
        fam = family(ext_of(path))
        if not allowed(path) or fam is None or fam.name in ("text", "data"):
            continue
        text = read_text(root, path)
        if not text or ("deming." not in text and "cortad.com/api/v1/" not in text):
            continue
        for m in _LINES.finditer(text):
            found.append({"path": path, "line": text.count("\n", 0, m.start()) + 1, "what": f"deming.{m[1]}" if m[1] else f"/v1/{m[2]}"})
    return found
