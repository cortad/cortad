"""Frameworks watched where no watched server calls them: the ASGI and WSGI ones at their own entry
(Starlette and FastAPI, Flask, Django, Quart, Litestar), and those that answer from a server of their
own (Sanic, Tornado, aiohttp.web) around their handling of each request, their response read as they
send it. A request a server already watches is left to it. Django's and Flask-Login's signed-in user is
read where the framework keeps it, once the app's own code has loaded it."""

from ..scope import Scope
from ..state import context
from .asgi import asgi_method
from .server import opened, wanted
from .wsgi import wsgi_method


def starlette(module, guard):
    return [(module.Starlette, "__call__", lambda original: asgi_method(original, guard))]


def flask(module, guard):
    def process_response(original):
        def process_response(self, response):
            guard(_verified_by, getattr(module.g, "_login_user", None))
            return original(self, response)
        return process_response

    return [(module.Flask, "wsgi_app", lambda original: wsgi_method(original, guard)), (module.Flask, "process_response", process_response)]


def django_base(module, guard):
    """request.user as Django caches it once the app's code has read it, or as Django REST framework
    sets it. One the app never read is never loaded here: that would cost a session read."""
    from django.utils.functional import LazyObject

    def user_of(request):
        held = request.__dict__
        given = held.get("user")
        if isinstance(given, LazyObject):
            given = held.get("_cached_user") or held.get("_acached_user")
        _verified_by(given)

    def get_response(original):
        def get_response(self, request):
            response = original(self, request)
            guard(user_of, request)
            return response
        return get_response

    def get_response_async(original):
        async def get_response_async(self, request):
            response = await original(self, request)
            guard(user_of, request)
            return response
        return get_response_async

    return [(module.BaseHandler, "get_response", get_response), (module.BaseHandler, "get_response_async", get_response_async)]


def _verified_by(user):
    """The user the app's own auth loaded, laid on the turn of the request it ran for."""
    store = context.get()
    scope = store if isinstance(store, Scope) else getattr(store, "parent", None)
    if scope is not None and user is not None:
        scope.verified = lambda: user


def django_wsgi(module, guard):
    return [(module.WSGIHandler, "__call__", lambda original: wsgi_method(original, guard))]


def django_asgi(module, guard):
    return [(module.ASGIHandler, "__call__", lambda original: asgi_method(original, guard))]


def quart(module, guard):
    return [(module.Quart, "__call__", lambda original: asgi_method(original, guard))]


def litestar(module, guard):
    return [(module.Litestar, "__call__", lambda original: asgi_method(original, guard))]


def _opened(asked):
    """A watch whose turn also reads the responses the framework sends itself."""
    watch = opened(asked)
    if watch is not None:
        watch.scope.watch = watch
    return watch


def _watch_now():
    """The watch of the request this code runs for, inside any turn the app began in it."""
    store = context.get()
    scope = store if isinstance(store, Scope) else getattr(store, "parent", None)
    return getattr(scope, "watch", None)


async def _watched(watch, run, done, guard):
    """run() inside the request's turn; done(what it returned) reads the answer."""
    token = context.set(watch.scope)
    try:
        out = await run()
    except BaseException as e:
        guard(watch.end, e)
        raise
    finally:
        context.reset(token)
    guard(done, out)
    return out


def _headers(pairs):
    """Every header line as the framework keeps it: its get() gives the first copy of a repeated one,
    or joins them."""
    return wanted((name.lower(), value) for name, value in pairs)


def sanic(module, guard):
    """Sanic's protocol, which takes the app's handle_request for each connection. Sanic rewrites
    handle_request itself from its source as its server starts, so the request is watched where the
    protocol calls it."""

    def asked(request):
        return request.path, request.query_string, _headers(request.headers.items()), request.match_info

    def done(watch, request):
        response = getattr(getattr(request, "stream", None), "response", None)
        if response is not None:
            watch.started(response.status, response.content_type)
        watch.read_whole(request.content_type, request.body)
        watch.finished = True
        watch.end()

    def watched(protocol):
        handle = protocol.request_handler

        async def request_handler(request, *args, **kwargs):
            watch = guard(_opened, lambda: asked(request))
            if watch is None:
                return await handle(request, *args, **kwargs)
            return await _watched(watch, lambda: handle(request, *args, **kwargs), lambda out: done(watch, request), guard)

        protocol.request_handler = request_handler

    def setup(original):
        def _setup(self, *args, **kwargs):
            original(self, *args, **kwargs)
            guard(watched, self)
        return _setup

    return [(getattr(module, "HttpProtocolMixin", None), "_setup", setup)]


def sanic_response(module, guard):
    """What a Sanic handler sends, whole (its body) or streamed (each part)."""

    def response_sent(response, data):
        watch = _watch_now()
        if watch is not None:
            watch.started(response.status, response.content_type)
            watch.sent(data if data else getattr(response, "body", None))

    def send(original):
        async def send(self, data=None, *args, **kwargs):
            guard(response_sent, self, data)
            return await original(self, data, *args, **kwargs)
        return send

    return [(getattr(module, "BaseHTTPResponse", None), "send", send)]


def tornado(module, guard):
    Handler = module.RequestHandler

    def asked(handler):
        request = handler.request
        return request.path, request.query, _headers(request.headers.get_all()), getattr(handler, "path_kwargs", None)

    def done(watch, handler):
        watch.started(handler.get_status(), handler._headers.get("Content-Type"))
        watch.read_whole(handler.request.headers.get("Content-Type"), handler.request.body)
        watch.finished = bool(getattr(handler, "_finished", False))
        watch.end()

    def _execute(original):
        async def _execute(self, *args, **kwargs):
            watch = guard(_opened, lambda: asked(self))
            if watch is None:
                return await original(self, *args, **kwargs)
            return await _watched(watch, lambda: original(self, *args, **kwargs), lambda out: done(watch, self), guard)
        return _execute

    def flushed(handler):
        watch = _watch_now()
        if watch is not None and watch.scope.calls:
            watch.started(handler.get_status(), handler._headers.get("Content-Type"))
            watch.sent(b"".join(handler._write_buffer))

    def flush(original):
        def flush(self, *args, **kwargs):
            guard(flushed, self)
            return original(self, *args, **kwargs)
        return flush

    return [(Handler, "_execute", _execute), (Handler, "flush", flush)]


def aiohttp_web(module, guard):
    """aiohttp.web_app: every request goes through Application._handle; a stream's parts through
    StreamResponse.write, a whole answer's body is on the response it returns."""

    def asked(request):
        return request.path, request.query_string, _headers(request.headers.items()), dict(request.match_info)

    def done(watch, request, response):
        watch.started(response.status, response.content_type)
        body = getattr(response, "body", None)
        if isinstance(body, (bytes, bytearray)):
            watch.sent(body)
        # The body the app read with request.read(), json() or text(), as aiohttp keeps it.
        watch.read_whole(request.content_type, getattr(request, "_read_bytes", None))
        watch.finished = True
        watch.end()

    def _handle(original):
        async def _handle(self, request, *args, **kwargs):
            watch = guard(_opened, lambda: asked(request))
            if watch is None:
                return await original(self, request, *args, **kwargs)
            return await _watched(watch, lambda: original(self, request, *args, **kwargs), lambda response: done(watch, request, response), guard)
        return _handle

    def wrote(response, data):
        watch = _watch_now()
        if watch is not None:
            watch.started(response.status, response.content_type)
            watch.sent(data)

    def write(original):
        async def write(self, data, *args, **kwargs):
            guard(wrote, self, data)
            return await original(self, data, *args, **kwargs)
        return write

    return [(module.Application, "_handle", _handle), (module.StreamResponse, "write", write)]
