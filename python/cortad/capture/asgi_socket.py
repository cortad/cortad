"""Chat over a WebSocket the app serves under ASGI (Starlette and FastAPI, Django Channels, Quart,
Litestar), as js/capture/inbound.mjs: each text message a person sends is a turn, as a request is, from
the moment the app receives it until its next message. What the app sends back on the socket is what the
person received, until the turn's model calls have ended and the socket has gone quiet. Nothing on the
socket is changed or held back."""

import asyncio
import json
from urllib.parse import parse_qs

from ..infer import socket_person_of
from ..scope import Scope
from ..state import context
from .server import wanted

_QUIET = 1.0
_MOST_BODY = 256 * 1024
_MOST_SENT = 128 * 1024


class Socket:
    """One connection: who is on it, and the turn answering on it now."""

    def __init__(self, scope):
        self.headers = wanted((k.decode("latin-1").lower(), v.decode("latin-1")) for k, v in scope.get("headers") or ())
        self.query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
        self.loop = asyncio.get_running_loop()
        self.open = None
        self.token = None

    def received(self, message):
        """A message from the person: the turn before it is over once its calls are, and a new one is
        entered in the app's task, for everything the app does with this message."""
        kind = message.get("type")
        if kind == "websocket.disconnect":
            return self.finish(self.open)
        text = message.get("text") if kind == "websocket.receive" else None
        if text is None:
            return None
        if self.open is not None and all(c.end is not None for c in self.open.calls):
            self.finish(self.open)
        turn = Scope()
        body = [text.encode("utf-8")] if len(text) <= _MOST_BODY else None
        turn.first = lambda: self.watch(turn, body)
        token = context.set(turn)
        if self.token is None:
            self.token = token
        return None

    def watch(self, turn, body):
        """The turn's first model call: what the app sends from here on is kept for it."""
        if self.open is not None and self.open is not turn:
            self.finish(self.open)
        self.open, turn.body, turn.sent, turn.size, turn.quiet = turn, body, [], 0, None
        turn.settle = lambda: Scope.settle(turn) if turn.closing is not None else self.loop.call_soon_threadsafe(self.arm, turn)

    def sent(self, message):
        turn = self.open
        if turn is None or turn.ended:
            return
        if message.get("type") == "websocket.close":
            return self.finish(turn)
        text = message.get("text") if message.get("type") == "websocket.send" else None
        if text is None or turn.size + len(text) > _MOST_SENT:
            return
        try:
            value = json.loads(text)
        except ValueError:
            value = text
        part = f"data: {json.dumps(value)}\n\n"
        turn.size += len(part)
        turn.sent.append(part)
        self.arm(turn)

    def arm(self, turn):
        """Once the turn's calls have ended, it goes when the socket has been quiet for a second."""
        if turn.ended or turn.closing is not None or not all(c.end is not None for c in turn.calls):
            return
        if turn.quiet is not None:
            turn.quiet.cancel()
        turn.quiet = self.loop.call_later(_QUIET, self.finish, turn)

    def finish(self, turn):
        if turn is None:
            return
        if getattr(turn, "quiet", None) is not None:
            turn.quiet.cancel()
        if self.open is turn:
            self.open = None
        sent = getattr(turn, "sent", None)
        turn.close({
            "user": socket_person_of(self.headers, self.query),
            "delivered": {"type": "text/event-stream", "parts": sent} if sent else None,
            "body": getattr(turn, "body", None),
        })

    def ended(self):
        self.finish(self.open)
        if self.token is not None:
            context.reset(self.token)


async def serve_socket(app, scope, receive, send, guard):
    """The app answering one WebSocket connection, each message a turn."""
    socket = guard(Socket, scope)
    if socket is None:
        return await app(scope, receive, send)

    async def received():
        message = await receive()
        guard(socket.received, message)
        return message

    async def sent(message):
        guard(socket.sent, message)
        await send(message)

    try:
        await app(scope, received, sent)
    finally:
        guard(socket.ended)
