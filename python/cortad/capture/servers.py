"""The servers that call a Python app, each handed the app watched, so whatever framework they serve is
covered: uvicorn, Hypercorn, Daphne, gunicorn, waitress, werkzeug's run_simple (Flask's app.run) and
wsgiref. A framework's own hook beneath one finds the request already watched and stays out.

uvicorn and gunicorn import the app inside a method of their own, and `import cortad.auto` in the app
runs while that method does: so the app is watched where the server reads it next, each connection's
protocol (uvicorn) and the worker's run (gunicorn)."""

from .asgi import asgi_app
from .wsgi import wsgi_app


def _watched(owner, attr, watch, guard):
    """owner.attr's app, watched once."""
    app = getattr(owner, attr, None)
    if app is not None and not getattr(app, "__cortad__", False):
        watched = guard(watch, app, guard)
        if watched is not None:
            setattr(owner, attr, watched)


def _after(attr, watch, guard):
    """A method that, once it has run, leaves the app it stored watched."""

    def make(original):
        def method(self, *args, **kwargs):
            out = original(self, *args, **kwargs)
            _watched(self, attr, watch, guard)
            return out
        return method

    return make


def _before(attr, watch, guard):
    """A method that first leaves the app it is about to use watched."""

    def make(original):
        def method(self, *args, **kwargs):
            _watched(self, attr, watch, guard)
            return original(self, *args, **kwargs)
        return method

    return make


def uvicorn_protocol(module, guard):
    """Each connection's protocol takes the app from the config: watched there once, for every protocol
    after it, and for this one."""

    def make(original):
        def __init__(self, *args, **kwargs):
            original(self, *args, **kwargs)
            _watched(self.config, "loaded_app", asgi_app, guard)
            self.app = self.config.loaded_app
        return __init__

    return [(getattr(module, name), "__init__", make) for name in ("H11Protocol", "HttpToolsProtocol") if hasattr(module, name)]


def gunicorn(module, guard):
    workers = (("SyncWorker", "wsgi", wsgi_app), ("ThreadWorker", "wsgi", wsgi_app), ("GeventWorker", "wsgi", wsgi_app), ("ASGIWorker", "asgi", asgi_app))
    return [(getattr(module, name), "run", _before(attr, watch, guard)) for name, attr, watch in workers if hasattr(module, name)]


def hypercorn(module, guard):
    return [(module.ASGIWrapper, "__init__", _after("app", asgi_app, guard)), (module.WSGIWrapper, "__init__", _after("app", wsgi_app, guard))]


def daphne(module, guard):
    return [(module.Server, "__init__", _after("application", asgi_app, guard))]


def waitress(module, guard):
    return [(module.BaseWSGIServer, "__init__", _after("application", wsgi_app, guard))]


def werkzeug(module, guard):
    return [(module.BaseWSGIServer, "__init__", _after("app", wsgi_app, guard))]


def wsgiref(module, guard):
    return [(module.WSGIServer, "set_app", _after("application", wsgi_app, guard))]
