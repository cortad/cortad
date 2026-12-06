"""deming.wrap, as js/hooks.mjs: the client handed in, its model calls watched as they happen. The SDK's
own method runs and its own return value goes back to the app; watching only reads what passes. OpenAI
and Anthropic send every request of a resource through its _post, helpers included (parse, stream,
the Agents SDK), so the hook sits there, on this one client."""

import inspect
import logging
import time
from urllib.parse import urlsplit

_WRAPPED = "__cortad__"
_log = logging.getLogger("cortad")
_warned = set()


def _warn_once(key, text):
    if key not in _warned:
        _warned.add(key)
        _log.warning("cortad: %s", text)


def hook(client, track):
    host = urlsplit(str(getattr(client, "base_url", "") or "")).netloc or None
    if hasattr(client, "chat") and hasattr(client, "responses"):
        _patch_post(client.chat.completions, "openai", host, {"/chat/completions": "openai.chat"}, track)
        _patch_post(client.responses, "openai", host, {"/responses": "openai.responses"}, track)
    elif hasattr(client, "messages"):
        for resource in (client.messages, getattr(getattr(client, "beta", None), "messages", None)):
            _patch_post(resource, "anthropic", host, {"/v1/messages": "anthropic.messages"}, track)
    elif hasattr(getattr(client, "models", None), "generate_content"):
        for models in (client.models, getattr(getattr(client, "aio", None), "models", None)):
            _patch_google(models, track)
    else:
        _warn_once("client", "deming.wrap does not know this client, so its calls are not captured.")
    return client


def _snapshot(params):
    """The lists an app keeps appending to are copied, so the call keeps the messages it was sent."""
    if not isinstance(params, dict):
        return params
    copy = dict(params)
    for k in ("messages", "input", "contents"):
        if isinstance(copy.get(k), list):
            copy[k] = list(copy[k])
    return copy


def _patch_post(resource, provider, host, apis, track):
    original = getattr(resource, "_post", None)
    if original is None or getattr(original, _WRAPPED, False):
        return

    def start(path, kwargs):
        api = apis.get(str(path).split("?")[0])
        return track(provider=provider, host=host, api=api, params=_snapshot(kwargs.get("body"))) if api else None

    if inspect.iscoroutinefunction(original):
        async def post(path, *args, **kwargs):
            call = start(path, kwargs)
            if call is None:
                return await original(path, *args, **kwargs)
            try:
                out = await original(path, *args, **kwargs)
            except BaseException as e:
                call.done(e)
                raise
            return _seen(out, call)
    else:
        def post(path, *args, **kwargs):
            call = start(path, kwargs)
            if call is None:
                return original(path, *args, **kwargs)
            try:
                out = original(path, *args, **kwargs)
            except BaseException as e:
                call.done(e)
                raise
            return _seen(out, call)

    setattr(post, _WRAPPED, True)
    resource._post = post


def _seen(value, call):
    """The response as the SDK parsed it; a stream is followed as the app reads it."""
    try:
        source = getattr(value, "_iterator", None)
        if source is not None and (hasattr(value, "__iter__") or hasattr(value, "__aiter__")):
            value._iterator = _arelay(source, call) if hasattr(source, "__anext__") else _relay(source, call)
            return value
        if hasattr(value, "model_dump"):
            call.result = value
    except Exception:
        pass
    call.done()
    return value


def _relay(source, call):
    call.chunks = []
    try:
        for item in source:
            if call.first is None:
                call.first = time.time()
            call.chunks.append(item)
            yield item
    except BaseException as e:
        call.done(None if isinstance(e, GeneratorExit) else e)
        raise
    finally:
        call.done()


async def _arelay(source, call):
    call.chunks = []
    try:
        async for item in source:
            if call.first is None:
                call.first = time.time()
            call.chunks.append(item)
            yield item
    except BaseException as e:
        call.done(None if isinstance(e, GeneratorExit) else e)
        raise
    finally:
        call.done()


def _patch_google(models, track):
    if models is None:
        return
    for name, streams in (("generate_content", False), ("generate_content_stream", True)):
        original = getattr(models, name, None)
        if original is not None and not getattr(original, _WRAPPED, False):
            wrapped = _google_method(original, streams, track)
            setattr(wrapped, _WRAPPED, True)
            setattr(models, name, wrapped)


def _google_method(original, streams, track):
    def start(kwargs):
        params = {"model": kwargs.get("model"), "contents": kwargs.get("contents"), "config": kwargs.get("config")}
        return track(provider="google", host=None, api="google.generate", params=_snapshot(params))

    if inspect.iscoroutinefunction(original):
        async def method(*args, **kwargs):
            call = start(kwargs)
            try:
                out = await original(*args, **kwargs)
            except BaseException as e:
                if call:
                    call.done(e)
                raise
            if call is None:
                return out
            if streams:
                return _arelay(out, call)
            call.result = out
            call.done()
            return out
    else:
        def method(*args, **kwargs):
            call = start(kwargs)
            try:
                out = original(*args, **kwargs)
            except BaseException as e:
                if call:
                    call.done(e)
                raise
            if call is None:
                return out
            if streams:
                return _relay(out, call)
            call.result = out
            call.done()
            return out
    return method
