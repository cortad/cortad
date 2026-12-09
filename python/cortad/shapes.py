"""A finished turn in the format /v1/turns reads, as js/shapes.mjs writes it. This runs on the
background thread, never in a request: each call is read into one shape (providers.py), a call seen on
the network is read back from its bytes first, tool calls are taken from the model's own messages, a
message already sent earlier in the turn is counted, not sent again, and a turn Cortad opened itself
says which call answered the person."""

from types import SimpleNamespace

from . import infer
from .capture.budget import release
from .capture.read import read_http
from .capture.realtime import read_realtime
from .encode import encode, plain
from .providers import READ, REDUCE


def _ms(t):
    return None if t is None else round(t * 1000)


def shape(turn):
    calls, said, texts, tools = _calls(getattr(turn, "calls", None) or [])
    out = {"id": turn.id, "start": _ms(turn.start), "end": _ms(getattr(turn, "finish", None)), "calls": calls, "tool_calls": list(tools.values())}
    for k in ("conversation", "user", "input", "output", "properties", "release", "replay", "visit"):
        out[k] = getattr(turn, k, None)
    out["error"] = _problem(getattr(turn, "error", None))
    return _inferred(out, turn, said, texts) if getattr(turn, "auto", False) else out


def _calls(raws):
    """Each call read into one shape; also what each was sent (said) and answered (texts), and the tool
    calls of the turn."""
    calls, said, texts, bodies, tools, previous = [], [], [], [], {}, []
    for raw in raws:
        call = _from_http(raw) if hasattr(raw, "http") else _from_realtime(raw) if hasattr(raw, "events") else raw
        read = _read(call) if call is not None else None
        if read is None:
            continue
        for r in read["results"]:
            t = tools.get(r["id"])
            if t and t["returned"] is None:
                t.update(result=r["result"], error=r.get("error"), returned=_ms(call.start))
        for q in read["requested"]:
            tools[q["id"]] = {"id": q["id"], "name": q["name"], "arguments": q["arguments"], "result": None, "error": None, "requested": _ms(call.end), "returned": None}
        # An SDK's retry of a call that failed is the same call, sent again.
        body = getattr(call, "body", None)
        retries = 0
        if body is not None and bodies and bodies[-1] == body and calls and calls[-1]["error"]:
            retries = calls[-1].get("retries", 0) + 1
            for each in (calls, said, texts, bodies):
                each.pop()
            previous = said[-1] if said else []
        prior = _shared(previous, read["messages"])
        previous = read["messages"]
        calls.append(_call(call, read, prior, retries))
        said.append(read["messages"])
        texts.append(infer.plain(read["output"]))
        bodies.append(body)
    return calls, said, texts, tools


def _read(call):
    try:
        params = plain(call.params or {})
        chunks = getattr(call, "chunks", None)
        result = REDUCE[call.api]([c for c in map(plain, chunks) if isinstance(c, dict)]) if chunks is not None else plain(call.result)
        return READ[call.api](params, result if isinstance(result, dict) else None)
    except Exception:
        return None


def _call(call, read, prior, retries):
    out = {"provider": call.provider, "host": call.host, "model": read["model"], "settings": read["settings"]}
    if prior:
        out["prior"] = prior
    out.update(
        messages=read["messages"][prior:], tools=read["tools"] or [], output=read["output"], usage=read["usage"],
        start=_ms(call.start), first_token=_ms(call.first), end=_ms(call.end), finish=read["finish"], error=_problem(call.error),
    )
    if retries:
        out["retries"] = retries
    return out


def _inferred(out, turn, said, texts):
    """A turn Cortad opened itself: the call that answered the person, what they said and received, and
    for a conversation the app did not name, the words that let Cortad join it to the turns around it."""
    body = getattr(turn, "body", None)
    if body and not (turn.conversation and turn.user):
        # Ids the request's JSON body carried, where nothing earlier named them.
        found = infer.from_body(body)
        if not turn.conversation and found.get("conversation"):
            turn.conversation, turn.conversation_source = found["conversation"], "request"
        if not turn.user and found.get("user"):
            turn.user, turn.user_source = found["user"], "body"
        out["conversation"] = turn.conversation
    given = getattr(turn, "delivered", None)
    delivered = infer.delivered_text(given["type"], _joined(given["parts"])) if given else ""
    primary = _primary(texts, delivered, said)
    messages = said[primary] if 0 <= primary < len(said) else []
    answer = texts[primary] if 0 <= primary < len(texts) else None
    if out["input"] is None:
        out["input"] = _person_said(messages)
    if out["output"] is None:
        out["output"] = delivered or answer or None
    out.update(
        primary=primary if out["calls"] else None,
        delivered={"type": given["type"], "text": delivered} if delivered else None,
        status=getattr(turn, "status", None), aborted=getattr(turn, "aborted", None),
        spans=[_step(s) for s in turn.spans] if getattr(turn, "spans", None) else None,
        user_source=turn.user_source if getattr(turn, "user", None) else None,
        conversation_source=turn.conversation_source if out["conversation"] else "inferred",
    )
    if not out["conversation"]:
        replies = [infer.gist(infer.plain(_said(m))) for m in messages if isinstance(m, dict) and m.get("role") in ("assistant", "model")]
        out["gists"] = {"links": list(dict.fromkeys(r for r in replies if r))[-40:], "answers": list(dict.fromkeys(g for g in (infer.gist(answer), infer.gist(delivered)) if g))}
    return out


def _joined(parts):
    return "".join(parts) if all(isinstance(p, str) for p in parts) else b"".join(parts).decode("utf-8", "replace")


def _said(m):
    return m["content"] if m.get("content") is not None else m.get("parts")


def _step(s):
    return {"kind": "http", "method": s.method, "host": s.host, "path": s.path, "start": _ms(s.start), "status": s.status, "end": _ms(s.end)}


def _primary(texts, delivered, said):
    """The call whose answer reached the person; failing that, the one that read the most of the
    conversation. A router, title or moderation call never stands for the turn."""
    d = infer.gist(delivered)
    if d:
        for i in range(len(texts) - 1, -1, -1):
            g = infer.gist(texts[i])
            if g and (d.startswith(g[:60]) or g.startswith(d[:60])):
                return i
    best = -1
    for i, text in enumerate(texts):
        if text and (best < 0 or len(said[i]) >= len(said[best])):
            best = i
    return len(texts) - 1 if best < 0 else best


_TOOL_RESULT = ("tool_result", "function_call_output", "tool-result", "toolResult")


def _person_said(messages):
    """What the person said: the last message of theirs that is words, not a tool's result."""
    for m in reversed(messages):
        if not isinstance(m, dict) or m.get("role") != "user":
            continue
        content = _said(m)
        if isinstance(content, list) and content and all(isinstance(b, dict) and (b.get("type") in _TOOL_RESULT or b.get("toolResult") or b.get("functionResponse")) for b in content):
            continue
        text = infer.plain(content)
        if text:
            return text
    return None


def _from_realtime(raw):
    """A realtime answer, read from its socket's events."""
    try:
        r = read_realtime(raw)
    except Exception:
        r = None
    if not r:
        return None
    return SimpleNamespace(provider=raw.provider, host=raw.host, api=r["api"], params=r["params"], result=r["result"], chunks=None, start=raw.start, first=None, end=raw.end, error=None)


def _from_http(raw):
    """A model call seen on the network, as the SDK hooks would have recorded it. Its bytes go back to
    the budget whether or not it reads as a model call."""
    try:
        r = read_http(raw) if raw.http else None
    except Exception:
        r = None
    release(raw)
    if not r:
        return None
    return SimpleNamespace(
        provider=raw.provider, host=raw.host, api=r.get("api") or raw.api, params=r["params"], result=r.get("result"), chunks=r.get("chunks"),
        start=raw.start, first=raw.first, end=raw.end, error=raw.error if raw.error is not None else r.get("error"), body=r["body"],
    )


def _shared(before, now):
    k = 0
    while k < len(before) and k < len(now) and (before[k] is now[k] or encode(before[k]) == encode(now[k])):
        k += 1
    return k


def _problem(e):
    if e is None:
        return None
    if isinstance(e, dict):  # an answer's status, or a failure read from its body
        status, message = e.get("status"), e.get("message")
        return {"name": e.get("name"), "message": str(message) if message is not None else f"HTTP {status}" if status else str(e), "status": status}
    statuses = (getattr(e, k, None) for k in ("status_code", "status", "code"))
    return {"name": type(e).__name__, "message": str(e), "status": next((s for s in statuses if isinstance(s, int) and not isinstance(s, bool)), None)}
