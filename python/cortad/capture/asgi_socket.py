"""Chat over a WebSocket the app serves under ASGI (Starlette and FastAPI, Django Channels, Quart,
Litestar), as js/capture/inbound.mjs: each text message a person sends is a turn, entered in the app's
own task when the app receives it, with the person from the upgrade request: the user the app's auth
middleware verified, or the header CORTAD_USER_HEADER names. Nothing on the socket is changed or held
back."""

from ..infer import person_of
from ..state import context, on
from .server import wanted
from .socket_turns import Turns


class Socket:
    """One connection under ASGI."""

    def __init__(self, scope):
        headers = wanted((k.decode("latin-1").lower(), v.decode("latin-1")) for k, v in scope.get("headers") or ())
        self.turns = Turns(lambda: person_of(headers, getattr(on(), "user_header", None), scope.get("user")))
        self.token = None

    def received(self, message):
        kind = message.get("type")
        if kind == "websocket.disconnect":
            return self.turns.ended()
        text = message.get("text") if kind == "websocket.receive" else None
        if text is None:
            return None
        token = context.set(self.turns.begin(text))
        if self.token is None:
            self.token = token
        return None

    def sent(self, message):
        kind = message.get("type")
        if kind == "websocket.close":
            return self.turns.ended()
        if kind == "websocket.send" and message.get("text") is not None:
            self.turns.sent(message["text"])
        return None

    def ended(self):
        self.turns.ended()
        if self.token is not None:
            try:
                context.reset(self.token)
            except ValueError:
                pass  # the app read the socket in a task of its own, and its context ended with it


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
