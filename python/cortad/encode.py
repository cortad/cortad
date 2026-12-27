"""JSON for anything an app hands a model, as js/encode.mjs writes it: long strings cut with a count,
bytes as their size, cycles and very deep values marked, so one odd value never fails a batch. clean,
when given, rewrites each string of words on the way (the mask Deming applies before anything leaves)."""

import dataclasses
import datetime
import json
import math

from .pii import emails

_MOST_STRING = 64 * 1024
_DEEPEST = 24

# Ids, digests and names a mask leaves as they are, but for an email address in one; every other string
# a turn carries is words. A name keeps a string or a list of strings, never what a dict under it holds,
# and `user` is the person's digest on the turn itself alone: inside what the app sent a model it is
# words like any other. With health on, `name` stays only where it names a tool (health.py).
_KEEP = frozenset(("id", "conversation", "links", "answers", "release", "replay", "visit", "model", "provider", "host", "sdk", "role", "type", "finish", "user_source", "conversation_source", "method", "kind", "turn", "name", "tool_call_id", "tool_use_id", "call_id", "toolUseId", "mask"))


def _words(v):
    return isinstance(v, str) or (isinstance(v, (list, tuple)) and all(isinstance(x, str) for x in v))


def _kept(key, value, depth):
    return _words(value) and (key in _KEEP or (key == "user" and depth == 0))


def _under(clean, key, value, holder, at, depth):
    """The mask for what lies under key in holder, found under at: the one clean.under gives for the key,
    a kept name's (emails, or clean.kept), or clean itself."""
    under = getattr(clean, "under", None)
    mask = under and under(key, holder, at)
    if mask:
        return mask
    return getattr(clean, "kept", emails) if _kept(key, value, depth) else clean


def _key_of(mask, key, used):
    """A key masked as the turn's words are, but a kept name; two keys of one dict masked alike are told
    apart by a count."""
    masked = key if key in _KEEP else mask(key)
    out, n = masked, 2
    while masked != key and out in used:
        out, n = f"{masked} {n}", n + 1
    return out


def _dict(value, depth, stack, clean, at):
    keys = getattr(clean, "key", None)
    out = {}
    for k, v in value.items():
        if callable(v):
            continue
        k = str(k)
        out[_key_of(keys, k, out) if keys else k] = plain(v, depth + 1, stack, clean and _under(clean, k, v, value, at, depth), k)
    return out


def encode(value, clean=None):
    return json.dumps(plain(value, clean=clean), ensure_ascii=False, separators=(",", ":"))


def plain(value, depth=0, stack=None, clean=None, at=None):
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        cut = len(value) - _MOST_STRING
        value = f"{value[:_MOST_STRING]}[cut {cut} characters]" if cut > 0 else value
        return clean(value) if clean else value
    if isinstance(value, (int, float)) and getattr(clean, "whole", False):
        return clean(str(value))
    if isinstance(value, int):
        return value if abs(value) < 2**53 else str(value)
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"bytes": len(value)}
    if isinstance(value, (datetime.datetime, datetime.date)):
        return clean(value.isoformat()) if clean else value.isoformat()
    if depth > _DEEPEST:
        return "[deep]"
    stack = stack if stack is not None else set()
    if id(value) in stack:
        return "[circular]"
    stack.add(id(value))
    try:
        if isinstance(value, dict):
            out = _dict(value, depth, stack, clean, at)
        elif isinstance(value, (list, tuple, set, frozenset)):
            out = [plain(v, depth + 1, stack, clean, at) for v in value]
        elif hasattr(value, "model_dump"):
            out = plain(value.model_dump(mode="json", by_alias=True, exclude_unset=True), depth + 1, stack, clean, at)
        elif dataclasses.is_dataclass(value) and not isinstance(value, type):
            out = plain(dataclasses.asdict(value), depth + 1, stack, clean, at)
        else:
            out = clean(str(value)) if clean else str(value)
    except Exception:
        out = "[unreadable]"
    stack.discard(id(value))
    return out
