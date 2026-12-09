"""What a request shows about who is talking and in which conversation, as js/infer.mjs, read when the
response closes from what the request carried: its path, its query, its headers and cookies, the path
parameters the app's framework already matched, and, on the flush, the JSON body the framework read.
And the answer the person received, read back from what the app sent them."""

import base64
import math
import re
from urllib.parse import unquote

from .capture.body import parse

_MOST_ID = 200
_CONVERSATION = ("conversationId", "conversation_id", "sessionId", "session_id", "chatId", "chat_id", "threadId", "thread_id", "convoId", "convo_id")
_IN_PATH = re.compile(r"/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|\Z)")
_NOT_TEXT = re.compile(r"reason|think|tool|status|progress|title|citation|image|widget|step|search|meta|error|ping|start|usage", re.I)
_TEXT_EVENT = re.compile(r"delta|chunk|text|done|message|end", re.I)
_TEXT_KEYS = ("delta", "content", "text", "token", "message", "answer", "response", "output", "reply", "chunk")
_MOST_TEXT = 32 * 1024
_BEARER = re.compile(r"Bearer\s", re.I)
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


def person_of(headers):
    """headers: the request's, by lowercase name."""
    given = headers.get("x-user-id")
    if _id(given):
        return {"value": given, "source": "header"}
    sub = _token_subject(headers.get("authorization"))
    return {"value": _text(sub), "source": "token"} if _id(sub) else _session_of(headers.get("cookie"))


# A signed-in session the request carries as a cookie: a session token that is a JWT names its user
# (Clerk's __session, Supabase's); an opaque one (Auth.js, express-session) stands for the person as
# itself, and like every id leaves the app only as a digest.
_SESSIONS = re.compile(r"(?:^|;\s*)(__session|__Secure-authjs\.session-token|authjs\.session-token|__Secure-next-auth\.session-token|next-auth\.session-token|sb-access-token|connect\.sid|sessionid|session|sid)=([^;]{8,4096})")


def _session_of(cookie):
    m = _SESSIONS.search(cookie) if isinstance(cookie, str) else None
    if not m:
        return None
    value = unquote(m.group(2))
    sub = _token_subject(f"Bearer {value}")
    return {"value": _text(sub), "source": "token"} if _id(sub) else {"value": f"{m.group(1)}:{value}", "source": "session"}


_TOKEN_KEYS = ("token", "accessToken", "access_token", "jwt", "authorization")


def socket_person_of(headers, query, auth=None):
    """Who opened a socket, as js/infer.mjs's socketPersonOf: what a Socket.IO client sent when it
    connected (its auth), else the upgrade request's headers, else a token in its query, where browsers
    put one. query: the parsed query string, by name."""
    if isinstance(auth, dict):
        user = next((auth[k] for k in ("userId", "user_id") if _id(auth.get(k))), None)
        if user is not None:
            return {"value": _text(user), "source": "body"}
        for key in _TOKEN_KEYS:
            value = auth.get(key)
            sub = _token_subject(value if _BEARER.match(value) else f"Bearer {value}") if isinstance(value, str) else None
            if _id(sub):
                return {"value": _text(sub), "source": "token"}
    found = person_of(headers)
    if found is not None:
        return found
    for key in _TOKEN_KEYS:
        for value in query.get(key) or ():
            sub = _token_subject(value if _BEARER.match(value) else f"Bearer {value}")
            if _id(sub):
                return {"value": _text(sub), "source": "token"}
    return None


def from_body(parts):
    """The ids in a JSON body the app's framework read: a conversation field, the Vercel AI SDK's chat
    id beside its messages, and a person field."""
    body = parse(b"".join(p.encode("utf-8") if isinstance(p, str) else p for p in parts).decode("utf-8", "replace")) if parts else None
    if not isinstance(body, dict):
        return {}
    conversation = next((body[k] for k in _CONVERSATION if _id(body.get(k))), None)
    if conversation is None and _id(body.get("id")) and isinstance(body.get("messages"), list):
        conversation = body["id"]
    user = next((v for v in (body.get("userId"), body.get("user_id"), body.get("user") if isinstance(body.get("user"), str) else None) if _id(v)), None)
    return {"conversation": None if conversation is None else _text(conversation), "user": None if user is None else _text(user)}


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


def _token_subject(header):
    """The subject of a bearer JSON Web Token, read without verifying it: it names a person for grouping
    only, so it is sent marked as the token's word."""
    if not isinstance(header, str) or len(header) > 8192 or not _BEARER.match(header):
        return None
    parts = header[7:].strip().split(".")
    if len(parts) != 3:
        return None
    payload = parts[1].replace("-", "+").replace("_", "/")
    try:
        claims = parse(base64.b64decode(payload + "=" * (-len(payload) % 4), validate=True).decode("latin-1"))
    except ValueError:
        return None
    if not isinstance(claims, dict):
        return None
    return next((v for v in (claims.get(k) for k in ("sub", "user_id", "uid", "id")) if _id(v)), None)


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
