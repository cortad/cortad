"""The HTTP clients Python apps reach models through that do not send through http.client, each watched
as js/capture/net.mjs watches fetch: httpx and httpx2 (Client.send and AsyncClient.send: openai,
anthropic, groq, mistral, google-genai, cohere, litellm) and aiohttp (ClientSession._request). A body is
kept as it passes, on the response object itself; nothing reads it ahead of the app."""

import contextvars

from ..scope import current
from .net import abort, answered, begin, finish, got, sent

# A client sending through another (litellm's aiohttp transport under httpx) makes one request, seen once.
sending = contextvars.ContextVar("cortad_sending", default=False)
_MOST_READING = 1_000


def httpx(module, guard):
    """module: httpx, or httpx2, which has the same client."""

    def started(request):
        if sending.get() or (request.method != "POST" and current() is None):
            return None
        url = str(request.url)
        rec = begin(request.method, url, url)
        if rec is not None and rec.http is not None:
            try:
                sent(rec, request.content)
            except module.RequestNotRead:
                pass
        return rec

    def done(rec, response, stream, seen):
        headers = response.headers
        answered(rec, response.status_code, headers.get("content-type"), headers.get("content-encoding") if stream else None)
        if stream:
            response.stream = seen(response.stream, rec)
        else:
            got(rec, response.content)
            finish(rec)

    class Seen(module.SyncByteStream):
        def __init__(self, stream, rec):
            self.stream, self.rec = stream, rec

        def __iter__(self):
            return _relay(self.stream, self.rec, guard)

        def close(self):
            try:
                self.stream.close()
            finally:
                guard(finish, self.rec, abort())

    class SeenAsync(module.AsyncByteStream):
        def __init__(self, stream, rec):
            self.stream, self.rec = stream, rec

        def __aiter__(self):
            return _arelay(self.stream, self.rec, guard)

        async def aclose(self):
            try:
                await self.stream.aclose()
            finally:
                guard(finish, self.rec, abort())

    def watched(original):
        def send(self, request, *args, **kwargs):
            rec = guard(started, request)
            if rec is None:
                return original(self, request, *args, **kwargs)
            token = sending.set(True)
            try:
                response = original(self, request, *args, **kwargs)
            except BaseException as e:
                guard(finish, rec, e)
                raise
            finally:
                sending.reset(token)
            guard(done, rec, response, kwargs.get("stream", False), Seen)
            return response
        return send

    def watched_async(original):
        async def send(self, request, *args, **kwargs):
            rec = guard(started, request)
            if rec is None:
                return await original(self, request, *args, **kwargs)
            token = sending.set(True)
            try:
                response = await original(self, request, *args, **kwargs)
            except BaseException as e:
                guard(finish, rec, e)
                raise
            finally:
                sending.reset(token)
            guard(done, rec, response, kwargs.get("stream", False), SeenAsync)
            return response
        return send

    return [(module.Client, "send", watched), (module.AsyncClient, "send", watched_async)]


def aiohttp(module, guard):
    Reader = module.StreamReader
    # The readers of model calls' responses, by id: a reader has no room for one more attribute.
    # ponytail: one dropped without its end stays until 1,000 newer ones push it out.
    reading = {}

    class StreamReader(Reader):
        """The same reader, telling its call each part as it arrives."""

        __slots__ = ()

        def feed_data(self, data, *args, **kwargs):
            rec = reading.get(id(self))
            if rec is not None:
                guard(got, rec, data)
            return super().feed_data(data, *args, **kwargs)

        def set_exception(self, exc, *args, **kwargs):
            super().set_exception(exc, *args, **kwargs)
            guard(ended, self, exc)

    def ended(reader, error=None):
        rec = reading.pop(id(reader), None)
        if rec is not None:
            finish(rec, error)

    def started(session, method, url, kwargs):
        method = method.upper()
        if sending.get() or (method != "POST" and current() is None):
            return None
        build = getattr(session, "_build_url", None)
        try:
            target = str(build(url) if build else url)
        except Exception:
            return None  # aiohttp refuses the address to the app
        rec = begin(method, target, target)
        if rec is not None and rec.http is not None:
            sent(rec, _aiohttp_body(session, kwargs))
        return rec

    def done(session, rec, response, kwargs):
        decoded = kwargs.get("auto_decompress")
        if decoded is None:
            decoded = getattr(session, "_auto_decompress", True)
        answered(rec, response.status, response.headers.get("Content-Type"), None if decoded else response.headers.get("Content-Encoding"))
        reader = response.content
        if rec.http is not None and type(reader) is Reader:
            for part in reader._buffer:
                got(rec, part)
            reader.__class__ = StreamReader
            reading[id(reader)] = rec
            while len(reading) > _MOST_READING:
                reading.pop(next(iter(reading)))
        reader.on_eof(lambda: guard(eof, reader, rec))

    def eof(reader, rec):
        reading.pop(id(reader), None)
        finish(rec)

    def watched(original):
        async def _request(self, method, url, *args, **kwargs):
            rec = guard(started, self, method, url, kwargs)
            if rec is None:
                return await original(self, method, url, *args, **kwargs)
            try:
                response = await original(self, method, url, *args, **kwargs)
            except BaseException as e:
                guard(finish, rec, e)
                raise
            guard(done, self, rec, response, kwargs)
            return response
        return _request

    return [(module.ClientSession, "_request", watched)]


def _aiohttp_body(session, kwargs):
    if kwargs.get("json") is not None:
        dumps = getattr(session, "_json_serialize_bytes", None) or session._json_serialize
        try:
            return dumps(kwargs["json"])
        except Exception:
            return None  # aiohttp raises the same to the app
    data = kwargs.get("data")
    return data if isinstance(data, (bytes, bytearray, memoryview, str)) else None


def _relay(parts, rec, guard):
    """The parts as the app reads them, each kept as it passes."""
    try:
        for part in parts:
            guard(got, rec, part)
            yield part
    except GeneratorExit:
        guard(finish, rec, abort())
        raise
    except BaseException as e:
        guard(finish, rec, e)
        raise
    guard(finish, rec)


async def _arelay(parts, rec, guard):
    try:
        async for part in parts:
            guard(got, rec, part)
            yield part
    except GeneratorExit:
        guard(finish, rec, abort())
        raise
    except BaseException as e:
        guard(finish, rec, e)
        raise
    guard(finish, rec)
