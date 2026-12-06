"""send: the preview as the agent left it, checked for shape and for secrets again, in one request, as
js/send.mjs."""

import json
import os

from .api import DIR, Stop, post, read_session
from .describe import KINDS
from .masking import mask
from .rules import LIMITS


def read_preview(root):
    try:
        with open(os.path.join(root, DIR, "deming.json"), "rb") as f:
            raw = f.read()
    except OSError:
        raise Stop("noPreview") from None
    if len(raw) > LIMITS["previewBytes"] * 2:
        raise Stop("tooBig")
    try:
        preview = json.loads(raw)
    except ValueError as e:
        raise Stop("invalid", reason=str(e)) from None
    problem = _invalid(preview)
    if problem:
        raise Stop("invalid", reason=problem)
    return preview


def _invalid(p):
    if not isinstance(p, dict):
        return "it must be one JSON object"
    if "about" in p and not isinstance(p["about"], str):
        return "about must be text"
    if not isinstance(p.get("entries"), list):
        return "entries must be a list"
    for n, e in enumerate(p["entries"], 1):
        at = f"entry {n}"
        if not isinstance(e, dict):
            return f"{at} must be an object"
        if not isinstance(e.get("text"), str) or not e["text"].strip():
            return f"{at} needs its text"
        if "kinds" in e and not (isinstance(e["kinds"], list) and all(k in KINDS for k in e["kinds"])):
            return f"{at}: kinds are {', '.join(KINDS)}"
        if "path" in e and not isinstance(e["path"], str):
            return f"{at}: path must be text"
        lines = e.get("lines")
        if "lines" in e and not (isinstance(lines, list) and len(lines) == 2 and all(type(x) is int for x in lines) and 1 <= lines[0] <= lines[1]):
            return f"{at}: lines must be [first, last]"
    return None


def secrets_in(preview):
    """An agent may have added or edited entries: a value shaped like a secret anywhere stops the send."""
    held = []
    if isinstance(preview.get("about"), str):
        held += [{"where": "about", "name": f["name"]} for f in mask(preview["about"])[1]]
    for n, e in enumerate(preview["entries"], 1):
        for f in mask(e["text"])[1]:
            line = f":{e['lines'][0] + f['line']}" if isinstance(e.get("lines"), list) else ""
            held.append({"where": f"{e.get('id', f'entry {n}')} {e.get('path', '')}{line}".strip(), "name": f["name"]})
    return held


def send(root):
    session = read_session(root)
    preview = read_preview(root)
    held = secrets_in(preview)
    if held:
        raise Stop("secrets", held=held)
    return post(session["api"], "/v1/setup/describe", preview, session["session"])
