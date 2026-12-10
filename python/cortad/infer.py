"""What a request shows about who is talking and in which conversation, as js/infer.mjs, read when the
response closes from what the request carried: its path, its query, the path parameters the app's
framework already matched, and, on the flush, the JSON body the framework read. The person is the user
the app's own auth verified, or the header its own gateway sets where CORTAD_USER_HEADER names it;
nothing else a client sends names anyone. And the answer the person received, read back from what the
app sent them."""

import math
import re

from .capture.body import parse

_MOST_ID = 200
_CONVERSATION = ("conversationId", "conversation_id", "sessionId", "session_id", "chatId", "chat_id", "threadId", "thread_id", "convoId", "convo_id")
_IN_PATH = re.compile(r"/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|\Z)")
_NOT_TEXT = re.compile(r"reason|think|tool|status|progress|title|citation|image|widget|step|search|meta|error|ping|start|usage", re.I)
_TEXT_EVENT = re.compile(r"delta|chunk|text|done|message|end", re.I)
_TEXT_KEYS = ("delta", "content", "text", "token", "message", "answer", "response", "output", "reply", "chunk")
_MOST_TEXT = 32 * 1024
_DATA_LINE = re.compile(r"^data:", re.M)
_BLOCK = re.compile(r"\r?\n\r?\n")
_LINE = re.compile(r"\r?\n")
_NOT_WORD = re.compile(r"[\W_]+")


def _id(v):
    if isinstance(v, str):
        return v != "" and len(v) <= _MOST_ID
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _text(v):
    return str(int(v)) if isinstance(v, float) and v.is_integer() else str(v)


def person_of(headers, user_header=None, user=None):
    """headers: the request's, by lowercase name; user_header: the one CORTAD_USER_HEADER names; user:
    the user object the app's own auth left on the request (Django's, Starlette's, Flask-Login's)."""
    verified = _verified(user)
    if verified is not None:
        return {"value": verified, "source": "request"}
    given = headers.get(user_header) if user_header else None
    return {"value": given, "source": "header"} if _id(given) else None


def _verified(user):
    """The id of a user the app's own auth verified, read from what it already loaded; None for an
    anonymous one."""
    try:
        if getattr(user, "is_authenticated", False) is not True:
            return None
        return next((_text(v) for v in (getattr(user, n, None) for n in ("pk", "id", "username", "identity")) if _id(v)), None)
    except Exception:  # a user class of the app's own may raise from any property
        return None


def from_body(parts):
    """The conversation in a JSON body the app's framework read: a conversation field, or the Vercel AI
    SDK's chat id beside its messages."""
    body = parse(b"".join(p.encode("utf-8") if isinstance(p, str) else p for p in parts).decode("utf-8", "replace")) if parts else None
    if not isinstance(body, dict):
        return {}
    conversation = next((body[k] for k in _CONVERSATION if _id(body.get(k))), None)
    if conversation is None and _id(body.get("id")) and isinstance(body.get("messages"), list):
        conversation = body["id"]
    return {"conversation": None if conversation is None else _text(conversation)}


def conversation_of(params, query, path):
    """params: the path parameters the framework matched; query: each name's values."""
    for k in _CONVERSATION:
        if isinstance(params, dict) and _id(params.get(k)):
            return {"value": _text(params[k]), "source": "request"}
    for k in _CONVERSATION:
        # A name given twice is a list, as Express reads it, and names no conversation.
        values = query.get(k)
        if values and len(values) == 1 and _id(values[0]):
            return {"value": values[0], "source": "request"}
    m = _IN_PATH.search(path)
    return {"value": m.group(1), "source": "request"} if m else None


def delivered_text(kind, raw):
    """The text a person received, from the bytes the app sent: a stream's text events joined (a closing
    event that repeats the whole answer replaces the pieces), a JSON answer's text field, or plain text."""
    kind = kind or ""
    if not raw:
        return ""
    text = ""
    if "event-stream" in kind or _DATA_LINE.search(raw[:200]):
        for block in _BLOCK.split(raw):
            data = ""
            for line in _LINE.split(block):
                if line.startswith("data:"):
                    data += line[6 if line[5:6] == " " else 5:]
                elif line.startswith('0:"'):
                    data += line[2:]
            if not data or data == "[DONE]":
                continue
            event = parse(data)
            if isinstance(event, dict) and isinstance(event.get("type"), str) and _NOT_TEXT.search(event["type"]) and not _TEXT_EVENT.search(event["type"]):
                continue
            t = event if isinstance(event, str) else _text_in(event)
            if t:
                text = t if text and len(t) >= len(text) and t.startswith(text[:40]) else text + t
    elif "json" in kind:
        text = _text_in(parse(raw))
    elif kind.startswith("text/"):
        text = raw
    return text[:_MOST_TEXT]


def _text_in(v, depth=0):
    if isinstance(v, str):
        return v
    if depth > 4 or not isinstance(v, (dict, list)):
        return ""
    if isinstance(v, list):
        return "".join(_text_in(x, depth + 1) for x in v)
    choices = v.get("choices")
    if choices or isinstance(choices, (list, dict)):
        first = choices[0] if isinstance(choices, list) and choices else None
        first = first if isinstance(first, dict) else {}
        return _text_in(first.get("delta") if first.get("delta") is not None else first.get("message"), depth + 1)
    for k in _TEXT_KEYS:
        if k in v:
            t = _text_in(v[k], depth + 1)
            if t:
                return t
    return ""


def plain(v, depth=0):
    """Plain text of a message or output in any provider's shape: strings, content parts, blocks, parts."""
    if isinstance(v, str):
        return v
    if depth > 5 or not isinstance(v, (dict, list)):
        return ""
    if isinstance(v, list):
        return "\n".join(t for t in (plain(x, depth + 1) for x in v) if t)
    if isinstance(v.get("text"), str):
        return v["text"]
    return plain(next((v[k] for k in ("content", "parts", "output") if v.get(k) is not None), None), depth + 1)


def gist(text):
    """The same words however the app re-sent them: case, markup and spacing set aside, the opening kept."""
    g = _NOT_WORD.sub(" ", str(text if text is not None else "").lower()).strip()[:200]
    return g if len(g) >= 8 else None
