"""The turns of one connection the app serves, as js/capture/inbound.mjs keeps them: each message the
person sends is a turn from the moment the app takes it until their next message; what the app sends
back is what they received, until the turn's model calls have ended and the connection has been quiet
for a second. Used for WebSockets under ASGI (asgi_socket.py) and for Socket.IO (socketio.py)."""

import json
import threading

from ..scope import Scope

_QUIET = 1.0
_MOST_BODY = 256 * 1024
_MOST_SENT = 128 * 1024


class Turns:
    def __init__(self, person):
        self.person = person  # () -> who is on the connection, read when a turn goes out
        self.open = None

    def begin(self, body):
        """A message from the person: the turn before it is over once its calls are; the new turn is the
        one to run the app's handling of this message in. body: the message, for the ids it names."""
        if self.open is not None and all(c.end is not None for c in self.open.calls):
            self.finish(self.open)
        turn = Scope()
        kept = [body.encode("utf-8") if isinstance(body, str) else body] if body and len(body) <= _MOST_BODY else None
        turn.first = lambda: self.watch(turn, kept)
        return turn

    def watch(self, turn, body):
        """The turn's first model call: what the app sends from here on is kept for it."""
        if self.open is not None and self.open is not turn:
            self.finish(self.open)
        self.open, turn.body, turn.sent, turn.size, turn.quiet = turn, body, [], 0, None
        turn.settle = lambda: Scope.settle(turn) if turn.closing is not None else self.arm(turn)

    def sent(self, value):
        """Something the app sent on the connection: JSON-able, or text that may be JSON."""
        turn = self.open
        if turn is None or turn.ended:
            return
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError:
                pass
        part = f"data: {json.dumps(value, default=str)}\n\n"
        if turn.size + len(part) > _MOST_SENT:
            return
        turn.size += len(part)
        turn.sent.append(part)
        self.arm(turn)

    def arm(self, turn):
        """Once the turn's calls have ended, it goes when the connection has been quiet for a second."""
        if turn.ended or turn.closing is not None or not all(c.end is not None for c in turn.calls):
            return
        if turn.quiet is not None:
            turn.quiet.cancel()
        turn.quiet = threading.Timer(_QUIET, self.finish, (turn,))
        turn.quiet.daemon = True
        turn.quiet.start()

    def finish(self, turn):
        if turn is None:
            return
        if getattr(turn, "quiet", None) is not None:
            turn.quiet.cancel()
        if self.open is turn:
            self.open = None
        sent = getattr(turn, "sent", None)
        turn.close({
            "user": self.person(),
            "delivered": {"type": "text/event-stream", "parts": sent} if sent else None,
            "body": getattr(turn, "body", None),
        })

    def ended(self):
        self.finish(self.open)
