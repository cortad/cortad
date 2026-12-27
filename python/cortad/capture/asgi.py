"""Requests under ASGI: the app a server holds (uvicorn, Hypercorn, Daphne, gunicorn's ASGI worker) or a
framework's own entry (Starlette and FastAPI, Django, Quart, Litestar), watched through the messages it
receives and sends."""

import functools

from ..state import context
from .asgi_socket import serve_socket
from .server import opened, wanted

_BODIED = frozenset(("POST", "PUT", "PATCH"))


def asgi_method(original, guard):
    """__call__ of an ASGI framework's app: Starlette and FastAPI, Django, Quart, Litestar."""

    async def __call__(self, scope, receive, send):
        return await serve_asgi(functools.partial(original, self), scope, receive, send, guard)

    return __call__


def asgi_app(app, guard):
    """An ASGI application, as a server holds it."""
    if getattr(app, "__cortad__", False):
        return app

    async def watched(scope, receive, send):
        return await serve_asgi(app, scope, receive, send, guard)

    watched.__cortad__ = True
    return watched


async def serve_asgi(app, scope, receive, send, guard):
    if scope.get("type") == "websocket":
        return await serve_socket(app, scope, receive, send, guard)
    watch = guard(_asgi_opened, scope) if scope.get("type") == "http" else None
    if watch is None:
        return await app(scope, receive, send)
    if watch.body is not None:
        receive = _asgi_receive(watch, receive, guard)
    token = context.set(watch.scope)
    try:
        await app(scope, receive, _asgi_send(watch, send, guard))
    except BaseException as e:
        guard(watch.end, e)
        raise
    finally:
        context.reset(token)
    guard(watch.end)


def _asgi_opened(scope):
    watch = opened(lambda: _asgi_asked(scope))
    if watch is not None:
        # The user an ASGI auth middleware verified (Starlette's, FastAPI's, Litestar's) sits on the scope.
        watch.scope.verified = lambda: scope.get("user")
    if watch is not None and scope.get("method") in _BODIED:
        kind = length = None
        for k, v in scope.get("headers") or ():
            name = k.lower()
            if name == b"content-type":
                kind = v.decode("latin-1")
            elif name == b"content-length":
                length = v.decode("latin-1")
        watch.expect_body(kind, length)
    return watch


def _asgi_receive(watch, receive, guard):
    async def received():
        message = await receive()
        if message.get("type") == "http.request":
            guard(watch.read, message.get("body"))
        return message
    return received


def _asgi_send(watch, send, guard):
    async def sent(message):
        final = guard(_asgi_noted, watch, message)
        await send(message)
        if final:
            watch.finished = True
            guard(watch.end)
    return sent


def _asgi_noted(watch, message):
    """True for the response's last message."""
    kind = message.get("type")
    if kind == "http.response.start":
        watch.started(message.get("status"), next((v.decode("latin-1") for k, v in message.get("headers") or () if k.lower() == b"content-type"), ""))
    elif kind == "http.response.body":
        watch.sent(message.get("body"))
        return not message.get("more_body", False)
    return False


def _asgi_asked(scope):
    pairs = ((k.decode("latin-1").lower(), v.decode("latin-1")) for k, v in scope.get("headers") or ())
    raw = scope.get("raw_path")
    path = raw.decode("latin-1") if raw else scope.get("path", "")
    return path, scope.get("query_string", b"").decode("latin-1"), wanted(pairs), scope.get("path_params")
