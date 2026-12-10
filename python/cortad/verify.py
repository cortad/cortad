"""verify: the Deming lines in this project; where the register line is in, a self-test of capture with
the project's own client libraries; else the model clients still created without deming.wrap; and one
sample turn sent through the runtime's own transport, so Cortad marks the app's step done. As js/verify.mjs."""

import json
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

from .api import Stop, _json, read_session
from .files import allowed, ext_of, list_files, read_text
from .project import MANIFESTS, NODE_FILE, nearest, shown, venv_python
from .rules import CLIENTS, EVALS, TESTS, TOOLING, family
from .version import VERSION
from .wire import bearer, deliver, digester

_LINES = re.compile(r"\bdeming\.(begin|wrap|otlp|signal|identify|flush|context|run|handler|lambda)\s*\(|cortad\.com/api/v1/(traces|turns)\b|([\"']cortad/register[\"']|import\s+cortad\.auto)")
_SELFTEST_S = 60
_HERE = Path(__file__).resolve().parent


def verify(root):
    session = read_session(root)
    lines, unwrapped = _deming(root)
    if not lines:
        raise Stop("noLines")
    registered = [l for l in lines if l["what"] == "register"]
    tests = _self_tests(root, registered)
    failed = [x for t in tests for x in ([{"dir": t["dir"], "what": t["error"]}] if t.get("error") else [{"dir": t["dir"], "what": l["name"], "why": l.get("why")} for l in t["libraries"] if not l["ok"]])]
    if failed:
        raise Stop("captureFailed", failed=failed)
    t = round(time.time() * 1000)
    capture = [{"dir": x["dir"], "libraries": [l["name"] for l in x["libraries"]], "delivered": x["delivered"]} for x in tests]
    # Verify runs before the app has its API key, so the sample's ids are keyed with the setup session.
    digest = digester(session["session"])
    turn = {"id": str(uuid.uuid4()), "conversation": digest("conversation", "cortad-verify"), "user": digest("user", "cortad-verify"), "start": t, "end": t,
            "input": "Sample turn from cortad verify.", "output": "Received.", "calls": [], "tool_calls": []}
    if capture:
        turn["properties"] = {"capture": capture}
    try:
        status, _, raw = deliver(f"{session['api']}/v1/setup/verify", bearer(session["session"]), {"sdk": f"cortad-python/{VERSION}", "lines": lines, "turns": [turn]})
    except OSError as e:
        raise Stop("unreachable", reason=type(getattr(e, "reason", e)).__name__) from None
    if status == 401:
        raise Stop("sessionExpired")
    if not 200 <= status < 300:
        error = _json(raw).get("error")
        raise Stop("refused", status=status, reason=error if isinstance(error, str) else f"HTTP {status}")
    return {"lines": lines, "unwrapped": [] if registered else unwrapped, "capture": capture}


def _self_tests(root, registered):
    """Each service with the register line runs a self-test from its own .cortad folder, so the test
    loads the project's installed cortad and client libraries."""
    services = {}
    for l in registered:
        folder = os.path.dirname(os.path.join(root, l["path"]))
        if NODE_FILE.search(l["path"]):
            services[(nearest(root, folder, ["package.json"]), _node_test)] = None
        elif l["path"].endswith(".py"):
            services[(nearest(root, folder, MANIFESTS), _python_test)] = None
    return [test(root, dir) for dir, test in services if dir]


def _node_test(root, dir):
    node = shutil.which("node")
    if not node:
        return {"dir": shown(root, dir), "libraries": [], "error": "noNode"}
    return _run_self_test(root, dir, [node], _shipped("selftest.mjs", "js"), {"NODE_OPTIONS": ""})


def _python_test(root, dir):
    interpreter = venv_python(dir) or shutil.which("python3") or sys.executable
    return _run_self_test(root, dir, [interpreter], _HERE / "selftest.py", {})


def _shipped(name, repo_folder):
    """A file shipped beside this module, else the repository's copy."""
    beside = _HERE / name
    return beside if beside.exists() else _HERE.parent.parent / repo_folder / name


def _run_self_test(root, dir, command, source, env):
    """The self-test file copied into the service's .cortad, run there, and removed afterwards; its last
    stdout line is the result."""
    here = Path(dir, ".cortad")
    here.mkdir(mode=0o700, exist_ok=True)
    if not (here / ".gitignore").exists():
        (here / ".gitignore").write_text("*\n", encoding="utf-8")
    script = here / source.name
    shutil.copyfile(source, script)
    where = shown(root, dir)
    try:
        done = subprocess.run([*command, str(script)], cwd=dir, capture_output=True, text=True, errors="replace", timeout=_SELFTEST_S, env={**os.environ, **env})
        if done.returncode != 0:
            return {"dir": where, "libraries": [], "error": _tail(done.stderr)}
        result = json.loads(done.stdout.strip().split("\n")[-1])
    except subprocess.TimeoutExpired:
        return {"dir": where, "libraries": [], "error": f"timed out after {_SELFTEST_S} s"}
    except (OSError, ValueError) as e:
        return {"dir": where, "libraries": [], "error": str(e)}
    finally:
        script.unlink(missing_ok=True)
    if not result.get("register"):
        return {"dir": where, "libraries": [], "error": "cortad is not installed here"}
    return {"dir": where, **result}


def _tail(text):
    return " ".join(text.strip().split("\n")[-2:])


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
            lines.append({"path": path, "line": line_at(text, m.start()), "what": f"deming.{m[1]}" if m[1] else f"/v1/{m[2]}" if m[2] else "register"})
        # Tests and the root's tooling make clients the app never answers with.
        if (TESTS.search(path) or TOOLING.search(path)) and not EVALS.search(path):
            continue
        for m in CLIENTS.finditer(text):
            what = m[1] or m[2]
            at = m.start() + m[0].rindex(what)
            if not _wrapped(text, at):
                unwrapped.append({"path": path, "line": line_at(text, at), "what": f"genai.{what}" if m[2] else what})
    return lines, unwrapped
