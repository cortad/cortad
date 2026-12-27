"""A turn around every request the app's server answers, as js/capture/server.mjs: the watch every server
and framework hook opens (under ASGI in asgi.py, WSGI in wsgi.py, and the frameworks with servers of
their own in frameworks.py), never twice for one request. Opening one costs a small object and a
context variable; a request that never calls a model sends nothing and leaves nothing behind. Once a
model call joins, what the person receives is kept as the app sends it, with its status and whether it
finished. A JSON request's body is kept as the framework reads it, never read ahead of it, for the ids
in it."""

import re
from urllib.parse import parse_qs

from ..infer import conversation_of, person_of
from ..scope import Scope
from ..state import context, on

_MOST_BODY = 256 * 1024
_MOST_DELIVERED = 128 * 1024
_SENT = re.compile(r"text/|application/(?:[\w.+-]*json|x-ndjson)", re.ASCII)
_JSON = re.compile(r"json", re.I)
# The Cortad page tag's visit, which links the turn to its recording: its header on a request to the
# page's own server; on the app's other hosts a Content-Language entry x-cortad- and its 32 hex digits
# in four groups of 8, a valid BCP 47 tag CORS lets through unasked; or its cookie (up to the first
# dot) where the app sends credentials. Any site's page can send that Content-Language unasked too, so
# it counts only on a request the browser marks as from the app's own site, which page script cannot fake.
_VISIT = re.compile(r"[0-9a-f-]{8,64}")
_LANGUAGE = re.compile(r"(?:^|,)[ \t]*x-cortad-([0-9a-f]{8})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{8})[ \t]*(?:,|\Z)")
_SAME_SITE = ("same-origin", "same-site")
_COOKIE = re.compile(r"(?:^|;\s*)cortad_visit=([^;.]+)")
_VISIT_HEADERS = ("x-cortad-visit", "content-language", "sec-fetch-site", "cookie")


def header_names():
    """The headers a turn reads: the page tag's visit, and the person's where the app names its header
    in CORTAD_USER_HEADER."""
    wire = on()
    return _VISIT_HEADERS + (wire.user_header,) if wire is not None and wire.user_header else _VISIT_HEADERS


class Watch:
    """One request being answered: its turn, and what the person receives once a model call joins."""

    def __init__(self, asked):
        self.scope = Scope()
        self.asked = asked  # () -> (path, query, headers, path parameters), read only for a turn with calls
        self.params = None
        self.status = None
        self.type = ""
        self.parts = []
        self.size = 0
        self.cut = False
        self.finished = False
        self.error = None
        self.body = None
        self.room = 0

    def expect_body(self, kind, length):
        """A JSON body within the limit is kept as the framework reads it."""
        if kind and _JSON.search(kind) and (not length or (length.isdigit() and int(length) <= _MOST_BODY)):
            self.body, self.room = [], _MOST_BODY

    def read(self, chunk):
        """A part of the request's body, as the framework read it; past the limit none is kept."""
        if self.body is None or not chunk:
            return
        self.room -= len(chunk)
        if self.room < 0:
            self.body = None
        else:
            self.body.append(chunk if isinstance(chunk, bytes) else bytes(chunk))

    def read_whole(self, kind, data):
        """A body the framework read whole before the app's handler ran."""
        if isinstance(data, (bytes, bytearray)) and data and kind and _JSON.search(kind) and len(data) <= _MOST_BODY:
            self.body = [bytes(data)]

    def started(self, status, kind):
        self.status, self.type = status, kind or ""

    def sent(self, chunk):
        """What the person receives, as the app sends it; a compressed body is not read."""
        if not chunk or self.cut or not self.scope.calls:
            return
        if isinstance(chunk, str):
            chunk = chunk.encode("utf-8")
        if not isinstance(chunk, (bytes, bytearray, memoryview)):
            return
        if not _SENT.match(self.type) or chunk[:2] == b"\x1f\x8b" or self.size + len(chunk) > _MOST_DELIVERED:
            self.cut = True
            return
        self.size += len(chunk)
        self.parts.append(bytes(chunk))

    def end(self, error=None):
        """The request is over: its turn goes out once its calls have ended, and a request answered
        before any model call waits for its first."""
        if error is not None:
            self.error = error
        self.scope.close_later(self.seen)

    def seen(self):
        path, query, headers, params = self.asked()
        status = self.status
        error = self.error if self.error is not None else {"status": status} if status is not None and status >= 500 else None
        return {
            "status": status, "aborted": not self.finished, "error": error,
            "delivered": {"type": self.type, "parts": self.parts} if self.parts else None,
            "user": person_of(headers, getattr(on(), "user_header", None), self.scope.verified() if self.scope.verified else None),
            "conversation": conversation_of(params or self.params, parse_qs(query), path),
            "visit": _visit_of(headers), "body": self.body or None,
        }


def opened(asked):
    """A Watch, unless a server or an app this request passed through already watches it."""
    store = context.get()
    return None if isinstance(store, Scope) and not store.ended else Watch(asked)


def _visit_of(headers):
    header = headers.get("x-cortad-visit")
    if header is not None and _VISIT.fullmatch(header):
        return header
    m = headers.get("sec-fetch-site") in _SAME_SITE and _LANGUAGE.search(headers.get("content-language") or "")
    if m:
        return "{}-{}-{}-{}-{}{}".format(*m.groups())
    m = _COOKIE.search(headers.get("cookie") or "")
    return m.group(1) if m and _VISIT.fullmatch(m.group(1)) else None


def wanted(pairs):
    """The headers a turn reads, from each (lowercase name, value) the request carried, a repeated one
    joined. The person's header sent more than once names no one: a gateway that appends leaves the
    client's copy ahead of its own."""
    out = {}
    names = header_names()
    person = getattr(on(), "user_header", None)
    for name, value in pairs:
        if name in out:
            out[name] = None if name == person else f"{out[name]}{'; ' if name == 'cookie' else ', '}{value}"
        elif name in names:
            out[name] = value
    return out


def merged(name, value):
    """A header as a WSGI server left it in environ, where it joins a repeated one with commas. The
    person's header with a comma in it may hold a client's copy beside the gateway's, so it names no
    one."""
    if value is None or "," not in value or name != getattr(on(), "user_header", None):
        return value
    return None
