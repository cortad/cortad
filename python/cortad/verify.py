"""verify: the Deming lines in this project, the model clients still created without deming.wrap, and
one sample turn sent through the runtime's own transport, so Cortad marks the app's step done. As js/verify.mjs."""

import re
import time
import uuid

from .api import Stop, _json, read_session
from .files import allowed, ext_of, list_files, read_text
from .rules import CLIENTS, EVALS, TESTS, TOOLING, family
from .version import VERSION
from .wire import bearer, deliver

_LINES = re.compile(r"\bdeming\.(begin|wrap|otlp|signal|identify|flush)\s*\(|cortad\.com/api/v1/(traces|turns)\b")


def verify(root):
    session = read_session(root)
    lines, unwrapped = _deming(root)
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
    return {"lines": lines, "unwrapped": unwrapped}


# How far back from a client's construction the call around it is looked for.
_WRAP_REACH = 300
_WRAP = re.compile(r"deming\.wrap\s*$")
_NAME = re.compile(r"([\w$.]+)\s*=\s*(?:new\s+)?(?:[\w$]+\.)?$")


def _wrapped(text, at):
    """Whether the client made at `at` is wrapped: inside a deming.wrap( call still open around it, or
    assigned to a name this file hands to deming.wrap."""
    depth = 0
    for i in range(at - 1, max(0, at - _WRAP_REACH) - 1, -1):
        if text[i] == ")":
            depth += 1
        elif text[i] == "(":
            if depth == 0:
                if _WRAP.search(text[max(0, i - 20):i]):
                    return True
            else:
                depth -= 1
    m = _NAME.search(text[max(0, at - 120):at])
    return bool(m and re.search(r"deming\.wrap\(\s*" + re.escape(m[1]) + r"\s*[),]", text))


def _deming(root):
    lines, unwrapped = [], []

    def line_at(text, index):
        return text.count("\n", 0, index) + 1

    for path in list_files(root):
        fam = family(ext_of(path))
        if not allowed(path) or fam is None or fam.name in ("text", "data"):
            continue
        text = read_text(root, path)
        if not text:
            continue
        for m in _LINES.finditer(text):
            lines.append({"path": path, "line": line_at(text, m.start()), "what": f"deming.{m[1]}" if m[1] else f"/v1/{m[2]}"})
        # Tests and the root's tooling make clients the app never answers with.
        if (TESTS.search(path) or TOOLING.search(path)) and not EVALS.search(path):
            continue
        for m in CLIENTS.finditer(text):
            what = m[1] or m[2]
            at = m.start() + m[0].rindex(what)
            if not _wrapped(text, at):
                unwrapped.append({"path": path, "line": line_at(text, at), "what": f"genai.{what}" if m[2] else what})
    return lines, unwrapped
