"""Requests under WSGI: the app a server holds (gunicorn, waitress, werkzeug, wsgiref, Hypercorn) or a
framework's own entry (Flask, Django), watched through start_response, the body it returns, and the
request body it reads from wsgi.input."""

import functools

from ..state import context
from .server import HEADERS, opened

_WSGI_HEADERS = [(name, "HTTP_" + name.upper().replace("-", "_")) for name in HEADERS]


def wsgi_method(original, guard):
    """A WSGI framework's app: Flask.wsgi_app, Django's WSGIHandler.__call__."""

    def app(self, environ, start_response):
        return serve_wsgi(functools.partial(original, self), environ, start_response, guard)

    return app


def wsgi_app(app, guard):
    """A WSGI application, as a server holds it."""
    if getattr(app, "__cortad__", False):
        return app

    def watched(environ, start_response):
        return serve_wsgi(app, environ, start_response, guard)

    watched.__cortad__ = True
    return watched


def serve_wsgi(app, environ, start_response, guard):
    watch = guard(_wsgi_opened, environ, guard)
    if watch is None:
        return app(environ, start_response)
    token = context.set(watch.scope)
    try:
        body = app(environ, _wsgi_start(watch, start_response, environ, guard))
    except BaseException as e:
        guard(watch.end, e)
        raise
    finally:
        context.reset(token)
    return guard(_wsgi_body, watch, body, environ, guard) or body


def _wsgi_opened(environ, guard):
    watch = opened(lambda: _wsgi_asked(environ))
    if watch is not None:
        watch.expect_body(environ.get("CONTENT_TYPE"), environ.get("CONTENT_LENGTH"))
        stream = environ.get("wsgi.input")
        if watch.body is not None and stream is not None:
            environ["wsgi.input"] = (_InputInto if hasattr(stream, "readinto") else _Input)(stream, watch, guard)
    return watch


def _wsgi_start(watch, start_response, environ, guard):
    def start(status, headers, *args):
        guard(_wsgi_started, watch, status, headers, environ)
        return start_response(status, headers, *args)
    return start


def _wsgi_started(watch, status, headers, environ):
    code = status.split(" ", 1)[0]
    watch.started(int(code) if code.isdigit() else None, next((v for k, v in headers if k.lower() == "content-type"), ""))
    # A werkzeug app (Flask) leaves its matched path parameters on its request, still open here.
    watch.params = getattr(environ.get("werkzeug.request"), "view_args", None)


def _wsgi_body(watch, body, environ, guard):
    """The body as the server reads it, in the request's turn. A list is all there already; a file
    goes out as the server's file wrapper, unread."""
    if isinstance(body, (list, tuple)):
        for chunk in body:
            watch.sent(chunk)
        watch.finished = True
    elif not _is_file(body, environ):
        return _Body(watch, body, guard)
    watch.end()
    return None


def _is_file(body, environ):
    wrapper = environ.get("wsgi.file_wrapper")
    return isinstance(wrapper, type) and isinstance(body, wrapper)


class _Body:
    def __init__(self, watch, body, guard):
        self.watch, self.body, self.guard = watch, body, guard
        self.parts = iter(body)

    def __iter__(self):
        return self

    def __next__(self):
        token = context.set(self.watch.scope)
        try:
            chunk = next(self.parts)
        except StopIteration:
            self.watch.finished = True
            raise
        finally:
            context.reset(token)
        self.guard(self.watch.sent, chunk)
        return chunk

    def close(self):
        try:
            close = getattr(self.body, "close", None)
            if close is not None:
                close()
        finally:
            self.guard(self.watch.end)


class _Input:
    """The request's body stream, telling the watch each part the app reads; the rest is the stream's own."""

    __slots__ = ("_stream", "_watch", "_guard")

    def __init__(self, stream, watch, guard):
        self._stream, self._watch, self._guard = stream, watch, guard

    def read(self, *args):
        data = self._stream.read(*args)
        self._guard(self._watch.read, data)
        return data

    def readline(self, *args):
        line = self._stream.readline(*args)
        self._guard(self._watch.read, line)
        return line

    def readlines(self, *args):
        lines = self._stream.readlines(*args)
        for line in lines:
            self._guard(self._watch.read, line)
        return lines

    def __iter__(self):
        return self

    def __next__(self):
        line = self.readline()
        if not line:
            raise StopIteration
        return line

    def __getattr__(self, name):
        return getattr(self._stream, name)


class _InputInto(_Input):
    """The same, for a stream that reads into a buffer, which werkzeug prefers where it can."""

    __slots__ = ()

    def readinto(self, b):
        n = self._stream.readinto(b)
        if n:
            self._guard(self._watch.read, bytes(memoryview(b)[:n]))
        return n


def _wsgi_asked(environ):
    headers = {name: environ[key] for name, key in _WSGI_HEADERS if key in environ}
    return environ.get("SCRIPT_NAME", "") + environ.get("PATH_INFO", ""), environ.get("QUERY_STRING", ""), headers, None
