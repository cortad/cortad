"""Socket.IO servers (python-socketio, sync and asyncio), as js/capture/inbound.mjs reads Socket.IO: at
its own events, whichever transport carries them. Each event a person sends is a turn, with the person
from the handshake's header CORTAD_USER_HEADER names, where the app names one, the conversation from
the event's first object, and what the app emits back to that client as what they received."""

import json
from ..infer import person_of
from ..state import context, on
from .server import merged
from .socket_turns import Turns


def async_server(module, guard):
    yield from _methods(module.AsyncServer, guard, True)


def server(module, guard):
    yield from _methods(module.Server, guard, False)


def _methods(cls, guard, asynchronous):
    if asynchronous:
        def disconnect(original):
            async def _handle_disconnect(self, eio_sid, namespace, *args, **kwargs):
                guard(_gone, self, eio_sid, namespace)
                return await original(self, eio_sid, namespace, *args, **kwargs)
            return _handle_disconnect

        def event(original):
            async def _handle_event(self, eio_sid, namespace, id, data):
                turn = guard(_turn, self, eio_sid, namespace, data)
                if turn is None:
                    return await original(self, eio_sid, namespace, id, data)
                token = context.set(turn)
                try:
                    return await original(self, eio_sid, namespace, id, data)
                finally:
                    context.reset(token)
            return _handle_event

        def emit(original):
            async def emitted(self, event, data=None, *args, **kwargs):
                guard(_said, self, data, args, kwargs)
                return await original(self, event, data, *args, **kwargs)
            return emitted
    else:
        def disconnect(original):
            def _handle_disconnect(self, eio_sid, namespace, *args, **kwargs):
                guard(_gone, self, eio_sid, namespace)
                return original(self, eio_sid, namespace, *args, **kwargs)
            return _handle_disconnect

        def event(original):
            def _handle_event(self, eio_sid, namespace, id, data):
                turn = guard(_turn, self, eio_sid, namespace, data)
                if turn is None:
                    return original(self, eio_sid, namespace, id, data)
                token = context.set(turn)
                try:
                    return original(self, eio_sid, namespace, id, data)
                finally:
                    context.reset(token)
            return _handle_event

        def emit(original):
            def emitted(self, event, data=None, *args, **kwargs):
                guard(_said, self, data, args, kwargs)
                return original(self, event, data, *args, **kwargs)
            return emitted

    yield cls, "_handle_disconnect", disconnect
    yield cls, "_handle_event", event
    yield cls, "emit", emit


def _state(server):
    state = server.__dict__.get("_cortad_turns")
    if state is None:
        state = server.__dict__["_cortad_turns"] = {"turns": {}}
    return state


def _gone(server, eio_sid, namespace):
    state = _state(server)
    sid = server.manager.sid_from_eio_sid(eio_sid, namespace or "/")
    turns = state["turns"].pop(sid, None)
    if turns is not None:
        turns.ended()


def _turn(server, eio_sid, namespace, data):
    wire = on()
    if wire is None:
        return None
    state = _state(server)
    sid = server.manager.sid_from_eio_sid(eio_sid, namespace or "/")
    turns = state["turns"].get(sid)
    if turns is None:
        header = wire.user_header
        given = merged(header, (server.environ.get(eio_sid) or {}).get("HTTP_" + header.upper().replace("-", "_"))) if header else None
        turns = state["turns"][sid] = Turns(lambda: person_of({header: given}, header))
    found = next((a for a in (data[1:] if isinstance(data, list) else []) if isinstance(a, dict)), None)
    return turns.begin(json.dumps(found) if found is not None else None)


def _said(server, data, args, kwargs):
    """An emit to one client whose turn is open: what that person received."""
    to = kwargs.get("to") or kwargs.get("room") or (args[0] if args else None)
    turns = _state(server)["turns"].get(to) if isinstance(to, str) else None
    if turns is not None and turns.open is not None and data is not None and not isinstance(data, (bytes, bytearray)):
        turns.sent(list(data) if isinstance(data, tuple) else data)
