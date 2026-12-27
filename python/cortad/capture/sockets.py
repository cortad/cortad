"""Realtime model APIs over WebSocket, as js/capture/socket.mjs: OpenAI's and Azure's Realtime and Gemini
Live. A socket is one conversation; each answer the model finishes on it is one turn. Events are kept
as they pass, audio left out, and read on the flush (realtime.py). The clients that carry them are
watched in socket_clients.py; nothing is sent, held back or changed on a socket."""

import re
import threading
import uuid
from collections import deque
from types import SimpleNamespace

from ..state import now, on
from .match import host_of

_REALTIME = re.compile(r"/realtime\b|BidiGenerateContent")
_MODEL = re.compile(r"[?&]model=([^&]+)")
_MOST_EVENTS = 2_000
# Audio streamed in and out is bytes, never words: those events are not kept. google-genai for Python
# names its client messages in snake case (realtime_input), the protocol's other spelling.
_AUDIO = re.compile(r'"type"\s*:\s*"(?:input_audio_buffer\.append|response\.(?:output_)?audio\.delta)"|"realtime_?[iI]nput"|"inline_?[dD]ata"')
_DONE = {"openai": re.compile(r'"type"\s*:\s*"response\.done"'), "gemini": re.compile(r'"turnComplete"\s*:\s*true')}
_USAGE = re.compile(r'"usageMetadata"')
_WAIT_S = 2.0
_DEFAULT_PORT = {"ws": 80, "wss": 443}


class Session:
    """One realtime socket. Its messages arrive on whichever thread reads the socket, so a lock keeps
    each answer whole."""

    def __init__(self, url):
        self.id = str(uuid.uuid4())
        self.kind = "gemini" if "BidiGenerateContent" in url else "openai"
        self.url = url.split("?")[0]
        m = _MODEL.search(url)
        self.model = m.group(1) if m else None
        self.events = deque(maxlen=_MOST_EVENTS)
        self.start = now()
        self.last = None
        self.waiting = None
        self.lock = threading.Lock()


class Realtime:
    """A finished answer on a socket, with every event the socket carried so far."""

    __slots__ = ("provider", "host", "api", "path", "model", "events", "start", "end")

    def __init__(self, session, end):
        self.provider = "google" if session.kind == "gemini" else "openai"
        self.host, self.api, self.path, self.model = host_of(session.url), f"realtime.{session.kind}", session.url, session.model
        self.events, self.start, self.end = list(session.events), session.last or session.start, end


def session_of(conn, url):
    """The socket's session, decided once: a realtime one, or False."""
    session = getattr(conn, "_cortad", None)
    if session is None:
        session = Session(url) if url and _REALTIME.search(url) else False
        conn._cortad = session
    return session


def address(secure, host, port, resource):
    scheme = "wss" if secure else "ws"
    host = f"[{host}]" if ":" in host else host
    return f"{scheme}://{host}{resource}" if port in (None, _DEFAULT_PORT[scheme]) else f"{scheme}://{host}:{port}{resource}"


def sent(session, data):
    if isinstance(data, str) and not _AUDIO.search(data):
        session.events.append((True, data))


def received(session, data):
    """data: a text message, or a binary one, kept where it is JSON."""
    if isinstance(data, (bytes, bytearray, memoryview)):
        data = bytes(data)
        if data[:1] != b"{":
            return
        data = data.decode("utf-8", "replace")
    if not isinstance(data, str) or _AUDIO.search(data):
        return
    with session.lock:
        # Gemini counts an answer's tokens in the message after its turnComplete: that one is the
        # answer's, and any other message starts the next.
        if session.waiting is not None and not _USAGE.search(data):
            _answered(session)
        session.events.append((False, data))
        if session.waiting is not None:
            _answered(session)
        elif _DONE[session.kind].search(data):
            if session.kind == "gemini":
                _wait(session)
            else:
                _answered(session)


def _wait(session):
    timer = threading.Timer(_WAIT_S, lambda: _late(session, timer))
    timer.daemon = True
    session.waiting = timer
    timer.start()


def _late(session, timer):
    with session.lock:
        if session.waiting is timer:
            _answered(session)


def _answered(session):
    """One finished answer: a turn of the socket's conversation, holding every event so far."""
    if session.waiting is not None:
        session.waiting.cancel()
        session.waiting = None
    wire = on()
    if wire is None:
        return
    end = now()
    call = Realtime(session, end)
    session.last = end
    wire.push("turns", SimpleNamespace(id=str(uuid.uuid4()), auto=True, start=call.start, finish=end, conversation=f"realtime:{session.id}", conversation_source="request", calls=[call]))
