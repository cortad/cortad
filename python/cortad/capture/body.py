"""Reading a body's text as JavaScript reads it, so Node and Python read the same bytes the same way:
JSON.parse, server-sent events, and truthiness."""

import json
import re

_BLOCK = re.compile(r"\r?\n\r?\n")
_LINE = re.compile(r"\r?\n")


def _no_constant(name):
    raise ValueError(f"{name} is not JSON")


def parse(s):
    """JSON.parse, or None: NaN and Infinity are not JSON to JavaScript, so they are not here."""
    if not isinstance(s, str) or not s:
        return None
    try:
        return json.loads(s, parse_constant=_no_constant)
    except (ValueError, RecursionError):
        return None


def events(body):
    """Server-sent events: each event's data lines joined; a closing [DONE] and anything unparsable left out."""
    out = []
    for block in _BLOCK.split(body):
        data = ""
        for line in _LINE.split(block):
            if line.startswith("data:"):
                data += ("\n" if data else "") + line[6 if line[5:6] == " " else 5:]
        if not data or data == "[DONE]":
            continue
        e = parse(data)
        if e is not None:
            out.append(e)
    return out


def truthy(v):
    """JavaScript's truthiness: every object and array is true, however empty."""
    return isinstance(v, (dict, list)) or bool(v)
