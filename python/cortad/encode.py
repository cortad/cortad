"""JSON for anything an app hands a model, as js/encode.mjs writes it: long strings cut with a count,
bytes as their size, cycles and very deep values marked, so one odd value never fails a batch."""

import dataclasses
import datetime
import json
import math

_MOST_STRING = 64 * 1024
_DEEPEST = 24


def encode(value):
    return json.dumps(plain(value), ensure_ascii=False, separators=(",", ":"))


def plain(value, depth=0, stack=None):
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        cut = len(value) - _MOST_STRING
        return f"{value[:_MOST_STRING]}[cut {cut} characters]" if cut > 0 else value
    if isinstance(value, int):
        return value if abs(value) < 2**53 else str(value)
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"bytes": len(value)}
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    if depth > _DEEPEST:
        return "[deep]"
    stack = stack if stack is not None else set()
    if id(value) in stack:
        return "[circular]"
    stack.add(id(value))
    try:
        if isinstance(value, dict):
            out = {str(k): plain(v, depth + 1, stack) for k, v in value.items() if not callable(v)}
        elif isinstance(value, (list, tuple, set, frozenset)):
            out = [plain(v, depth + 1, stack) for v in value]
        elif hasattr(value, "model_dump"):
            out = plain(value.model_dump(mode="json", by_alias=True, exclude_unset=True), depth + 1, stack)
        elif dataclasses.is_dataclass(value) and not isinstance(value, type):
            out = plain(dataclasses.asdict(value), depth + 1, stack)
        else:
            out = str(value)
    except Exception:
        out = "[unreadable]"
    stack.discard(id(value))
    return out
