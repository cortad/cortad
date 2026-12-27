"""Gemini and Vertex over gRPC (google-generativeai, vertexai, google-ai-generativelanguage,
google-cloud-aiplatform), as js/capture/grpc.mjs reads them off the wire. grpcio sends from C, so no
socket Python owns carries the bytes: each channel the app opens carries an interceptor instead, which
keeps a GenerateContent call's request and answers as the messages they are, read into their REST JSON
on the flush. Nothing about the call, its answers or its errors changes for the app."""

from ..state import now
from .budget import room
from .net import begin, finish


def channels(module, guard):
    """grpc.secure_channel and grpc.insecure_channel: the channel, intercepted."""
    for name in ("secure_channel", "insecure_channel"):
        yield module, name, lambda original: _sync(original, module, guard)


def aio_channels(module, guard):
    """grpc.aio's channels: the interceptors put first among the app's own."""
    for name in ("secure_channel", "insecure_channel"):
        yield module, name, lambda original: _aio(original, module, guard)


def _sync(original, grpc, guard):
    def channel(target, *args, **kwargs):
        made = original(target, *args, **kwargs)
        interceptor = guard(_Sync.make, grpc, target, guard)
        return grpc.intercept_channel(made, interceptor) if interceptor is not None else made

    return channel


def _aio(original, aio, guard):
    def channel(target, *args, **kwargs):
        made = guard(_Aio.make, aio, target, guard)
        if made is not None:
            kwargs["interceptors"] = [*made, *(kwargs.get("interceptors") or [])]
        return original(target, *args, **kwargs)

    return channel


def _start(target, details, request, guard):
    """The call this method is, if it is a model's: None for every other method."""
    method = details.method.decode() if isinstance(details.method, bytes) else details.method
    rec = begin("POST", f"https://{target}", method)
    if rec is None or rec.http is None:
        return None
    _keep(rec, "sent", request)
    return rec


def _keep(rec, side, message):
    h = rec.http
    if h is not None and room(h, getattr(message, "_pb", message).ByteSize()):
        h[side].append(message)


def _answer(rec, message):
    if rec.first is None:
        rec.first = now()
    _keep(rec, "got", message)


def _failed(error):
    details = getattr(error, "details", None)
    return {"name": "GrpcError", "message": details() if callable(details) else str(error)}


class _Sync:
    @staticmethod
    def make(grpc, target, guard):
        class Interceptor(grpc.UnaryUnaryClientInterceptor, grpc.UnaryStreamClientInterceptor):
            def intercept_unary_unary(self, continuation, details, request):
                rec = guard(_start, target, details, request, guard)
                outcome = continuation(details, request)
                if rec is not None:
                    outcome.add_done_callback(lambda done: guard(_settle, rec, done, grpc))
                return outcome

            def intercept_unary_stream(self, continuation, details, request):
                rec = guard(_start, target, details, request, guard)
                answers = continuation(details, request)
                return answers if rec is None else _Stream(answers, rec, grpc, guard)

        return Interceptor()


def _settle(rec, done, grpc):
    try:
        response = done.result()
    except grpc.RpcError as e:
        return finish(rec, _failed(e))
    _answer(rec, response)
    finish(rec)


class _Stream:
    """The answers as the app reads them, each kept on the way; everything else is the call's own."""

    def __init__(self, answers, rec, grpc, guard):
        self._answers, self._rec, self._grpc, self._guard = answers, rec, grpc, guard

    def __iter__(self):
        return self

    def __next__(self):
        try:
            answer = next(self._answers)
        except StopIteration:
            self._guard(finish, self._rec)
            raise
        except self._grpc.RpcError as e:
            self._guard(finish, self._rec, _failed(e))
            raise
        self._guard(_answer, self._rec, answer)
        return answer

    def __getattr__(self, name):
        return getattr(self._answers, name)


class _Aio:
    @staticmethod
    def make(aio, target, guard):
        class Unary(aio.UnaryUnaryClientInterceptor):
            async def intercept_unary_unary(self, continuation, details, request):
                rec = guard(_start, target, details, request, guard)
                call = await continuation(details, request)
                if rec is not None:
                    call.add_done_callback(lambda done: guard(_aio_settle, rec, done, aio))
                return call

        class Streamed(aio.UnaryStreamClientInterceptor):
            async def intercept_unary_stream(self, continuation, details, request):
                rec = guard(_start, target, details, request, guard)
                call = await continuation(details, request)
                return call if rec is None else _AioStream(call, rec, aio, guard)

        return [Unary(), Streamed()]


def _aio_settle(rec, done, aio):
    import asyncio

    async def read():
        try:
            response = await done
        except aio.AioRpcError as e:
            return finish(rec, _failed(e))
        _answer(rec, response)
        finish(rec)

    asyncio.get_running_loop().create_task(read())


class _AioStream:
    def __init__(self, call, rec, aio, guard):
        self._call, self._rec, self._aio, self._guard = call, rec, aio, guard

    def __aiter__(self):
        return self._each()

    async def _each(self):
        try:
            async for answer in self._call:
                self._guard(_answer, self._rec, answer)
                yield answer
        except self._aio.AioRpcError as e:
            self._guard(finish, self._rec, _failed(e))
            raise
        self._guard(finish, self._rec)

    async def read(self):
        answer = await self._call.read()
        if answer is self._aio.EOF:
            self._guard(finish, self._rec)
        else:
            self._guard(_answer, self._rec, answer)
        return answer

    def __await__(self):
        return self._call.__await__()

    def __getattr__(self, name):
        return getattr(self._call, name)
