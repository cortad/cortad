"""send-history, as js/history.mjs: the app's past conversations, read as JSON lines from the agent's
export and sent in parts as each fills. The conversation and person ids leave as the digests the app's
own turns carry, keyed with its API key, and every text is masked as the preview is: for secrets, and
with CORTAD_MASK=health as the app's own turns are. Cortad keeps each conversation once, so running a
cut-short send again resumes it."""

import json
import math
import re
from datetime import datetime, timedelta, timezone

from .api import Stop, post
from .health import cleaner
from .masking import mask
from .wire import digester

_PART_CONVERSATIONS = 500
_PART_BYTES = 900_000
_MOST_MESSAGES = 200
_MOST_TEXT = 8_000
_ROLES = ("user", "assistant")
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_TIME = re.compile(r"(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?", re.I)
_ZONE = re.compile(r"([+-])(\d{2}):?(\d{2})?")


def _iso(at):
    return at.strftime("%Y-%m-%dT%H:%M:%S.") + f"{at.microsecond // 1000:03d}Z"


def time_of(v):
    """A database's own way of writing a time, as js/history.mjs timeOf reads it."""
    if isinstance(v, bool):
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    if isinstance(v, int):
        return _iso(_EPOCH + timedelta(milliseconds=v)) if 0 <= v <= 2**53 - 1 else None
    m = _TIME.fullmatch(v.strip()) if isinstance(v, str) else None
    if not m:
        return None
    y, mo, d, h, mi, s, frac, zone = m.groups()
    try:
        wall = datetime(int(y), int(mo), int(d), int(h), int(mi), int(s or 0), int((frac or "0").ljust(3, "0")[:3]) * 1000, tzinfo=timezone.utc)
    except ValueError:
        return None
    if zone and zone.upper() != "Z":
        sign, zh, zm = _ZONE.fullmatch(zone).groups()
        wall -= (-1 if sign == "-" else 1) * timedelta(hours=int(zh), minutes=int(zm or 0))
    return _iso(wall) if wall >= _EPOCH else None


def _named(v):
    if isinstance(v, str) and v:
        return v
    if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
        return str(int(v)) if float(v).is_integer() else str(v)
    return None


def message_of(line):
    """One export line as a message, or None for a line that is not one."""
    try:
        m = json.loads(line)
    except ValueError:
        return None
    if not isinstance(m, dict):
        return None
    conversation, at, text = _named(m.get("conversation")), time_of(m.get("at")), m.get("text")
    if not conversation or m.get("role") not in _ROLES or not isinstance(text, str) or not text.strip() or not at:
        return None
    return {"conversation": conversation, "user": _named(m.get("user")), "role": m["role"], "text": text, "at": at}


def _conversations(lines, tally, health):
    clean = cleaner(True) if health else None
    seen = set()
    open_ = None
    for line in lines:
        if not line.strip():
            continue
        m = message_of(line)
        if m is None:
            tally["skipped"] += 1
            continue
        if open_ is None or open_["conversation"] != m["conversation"]:
            if open_:
                yield open_
            if m["conversation"] in seen:
                raise Stop("historyOrder", id=m["conversation"])
            seen.add(m["conversation"])
            open_ = {"conversation": m["conversation"], "user": m["user"], "messages": []}
        kept, found = mask(m["text"])
        text = clean(kept) if clean else kept
        tally["masked"] += len(found)
        if clean:
            tally["health"] += text.count("[redacted:") - kept.count("[redacted:")
        tally["messages"] += 1
        tally["from"] = min(tally.get("from") or m["at"], m["at"])
        tally["to"] = max(tally.get("to") or m["at"], m["at"])
        open_["user"] = open_["user"] or m["user"]
        open_["messages"].append({"role": m["role"], "text": text[:_MOST_TEXT], "at": m["at"]})
    if open_:
        yield open_


def _wire(c, digest):
    return {"id": digest("conversation", c["conversation"]), **({"user": digest("user", c["user"])} if c["user"] else {}), "messages": c["messages"][-_MOST_MESSAGES:]}


def preview_history(lines, health=False):
    """health: CORTAD_MASK is set, so every text is masked for health too."""
    tally = {"messages": 0, "masked": 0, "health": 0, "skipped": 0}
    conversations, first = 0, None
    for c in _conversations(lines, tally, health):
        conversations += 1
        first = first or c
    return {**tally, "conversations": conversations, "first": first}


def send_history(lines, session, key, health=False):
    """key: the app's CORTAD_API_KEY, so each id is the digest the app's own turns carry."""
    digest = digester(key)
    tally = {"messages": 0, "masked": 0, "health": 0, "skipped": 0}
    sent = {"taken": 0, "already": 0, "over": 0, "ours": 0, "old": 0, "conversations": 0, "full": False}
    part, size = [], 0

    def flush():
        nonlocal part, size
        if not part:
            return
        answer = post(session["api"], "/v1/history", {"source": "database", "conversations": part}, session["session"])
        for k in ("taken", "already", "over", "ours", "old"):
            sent[k] += answer.get(k) or 0
        sent["full"] = answer.get("left") == 0
        part, size = [], 0

    for c in _conversations(lines, tally, health):
        sent["conversations"] += 1
        w = _wire(c, digest)
        n = len(json.dumps(w, ensure_ascii=False))
        if len(part) >= _PART_CONVERSATIONS or size + n > _PART_BYTES:
            flush()
        if sent["full"]:
            break
        part.append(w)
        size += n
    if not sent["full"]:
        flush()
    if not sent["conversations"]:
        raise Stop("historyEmpty")
    return {**tally, **sent}
