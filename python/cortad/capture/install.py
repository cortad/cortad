"""Each library watched as it loads: one already imported is patched at once, any other right after its
own import finishes. A patch is applied once (a mark on the method), a method a version lacks is left
alone (as is a class it lacks), and an error of Cortad's own in one patch turns that patch off, says so
once, and never reaches the app."""

import functools
import importlib.abc
import logging
import sys

from . import clients, frameworks, grpcio, httpclient, servers, socket_clients, socketio, threads

_MARK = "__cortad__"
_log = logging.getLogger("cortad")


class Guard:
    def __init__(self, name):
        self.name = name
        self.on = True

    def __call__(self, fn, *args):
        if not self.on:
            return None
        try:
            return fn(*args)
        except Exception as e:
            self.on = False
            _log.warning("cortad: Deming stopped watching %s after an error of its own (%r); the app runs as before.", self.name, e)
            return None


_PATCHES = {
    # Outbound: every client, and the realtime sockets.
    "http.client": (httpclient.http_client,),
    "httpx": (clients.httpx,),
    "httpx2": (clients.httpx,),
    "aiohttp": (clients.aiohttp, socket_clients.aiohttp_ws),
    "websockets.protocol": (socket_clients.websockets_protocol,),
    "websockets.legacy.protocol": (socket_clients.websockets_legacy,),
    "websocket._core": (socket_clients.websocket_client,),
    "concurrent.futures.thread": (threads.executor,),
    "grpc": (grpcio.channels,),
    "grpc.aio": (grpcio.aio_channels,),
    "socketio.async_server": (socketio.async_server,),
    "socketio.server": (socketio.server,),
    # Inbound: the servers, then the frameworks no watched server calls.
    "uvicorn.protocols.http.h11_impl": (servers.uvicorn_protocol,),
    "uvicorn.protocols.http.httptools_impl": (servers.uvicorn_protocol,),
    "hypercorn.app_wrappers": (servers.hypercorn,),
    "daphne.server": (servers.daphne,),
    "gunicorn.workers.sync": (servers.gunicorn,),
    "gunicorn.workers.gthread": (servers.gunicorn,),
    "gunicorn.workers.ggevent": (servers.gunicorn,),
    "gunicorn.workers.gasgi": (servers.gunicorn,),
    "waitress.server": (servers.waitress,),
    "werkzeug.serving": (servers.werkzeug,),
    "wsgiref.simple_server": (servers.wsgiref,),
    "starlette.applications": (frameworks.starlette,),
    "flask": (frameworks.flask,),
    "django.core.handlers.base": (frameworks.django_base,),
    "django.core.handlers.wsgi": (frameworks.django_wsgi,),
    "django.core.handlers.asgi": (frameworks.django_asgi,),
    "quart.app": (frameworks.quart,),
    "litestar.app": (frameworks.litestar,),
    "sanic.server.protocols.http_protocol": (frameworks.sanic,),
    "sanic.response": (frameworks.sanic_response,),
    "tornado.web": (frameworks.tornado,),
    "aiohttp.web_app": (frameworks.aiohttp_web,),
}


def _patch(name, module):
    for patches in _PATCHES[name]:
        guard = Guard(f"{name} ({patches.__name__})")
        guard(_apply, patches, module, guard)


def _apply(patches, module, guard):
    for owner, method, make in patches(module, guard):
        original = getattr(owner, method, None) if owner is not None else None
        if original is not None and not getattr(original, _MARK, False):
            patched = functools.update_wrapper(make(original), original)
            setattr(patched, _MARK, True)
            setattr(owner, method, patched)


class _Then(importlib.abc.Loader):
    """The module's own loader, then its patch."""

    def __init__(self, loader, name):
        self.loader, self.name = loader, name

    def create_module(self, spec):
        return self.loader.create_module(spec)

    def exec_module(self, module):
        module.__loader__ = module.__spec__.loader = self.loader
        self.loader.exec_module(module)
        _patch(self.name, module)


class _Watch(importlib.abc.MetaPathFinder):
    """Every spec found for a watched name carries the patch, so a library that only looks for one (to
    learn whether it is installed) does not use up the watch."""

    def __init__(self, names):
        self.names = frozenset(names)

    def find_spec(self, name, path=None, target=None):
        if name not in self.names:
            return None
        for finder in sys.meta_path:
            find = getattr(finder, "find_spec", None) if finder is not self else None
            spec = find(name, path, target) if find else None
            if spec is not None:
                if spec.loader is not None and hasattr(spec.loader, "exec_module"):
                    spec.loader = _Then(spec.loader, name)
                return spec
        return None


def install():
    waiting = []
    for name in _PATCHES:
        module = sys.modules.get(name)
        if module is None:
            waiting.append(name)
        else:
            _patch(name, module)
    sys.meta_path.insert(0, _Watch(waiting))
