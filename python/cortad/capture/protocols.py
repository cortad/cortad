"""Providers whose own API is not the OpenAI, Anthropic or Google shape, read into one of those, so
shapes.py reads every model call the same way, as js/capture/protocols.mjs. Each takes the request's
JSON, the response's text and whether it streamed, and returns {api, params, result | chunks}."""

import base64
import re
import struct

from .body import events, parse, truthy

_ASSISTANT = re.compile(r"chatbot|assistant", re.I)
_SYSTEM = re.compile(r"system", re.I)
# The size in bytes of each AWS event stream header value type, after its type byte; strings and
# byte arrays (6, 7) carry their own length.
_HEADER_SIZES = {0: 0, 1: 0, 2: 1, 3: 2, 4: 4, 5: 8, 8: 8, 9: 16}


def get(v, *path):
    """v[path[0]][path[1]]..., as JavaScript's optional chaining reads it: None where a step is missing."""
    for k in path:
        if isinstance(k, int):
            v = v[k] if isinstance(v, list) and len(v) > k else None
        else:
            v = v.get(k) if isinstance(v, dict) else None
        if v is None:
            return None
    return v


def first(*values):
    """a ?? b ?? c."""
    return next((v for v in values if v is not None), None)


def text(v):
    """A value joined into text the way JavaScript's join and template strings write it."""
    if isinstance(v, str):
        return v
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int) or (isinstance(v, float) and v.is_integer()):
        return str(int(v))
    return "" if v is None else str(v)


def event_stream(data):
    """AWS's event stream, as Bedrock streams: frames of [total length, headers length, prelude CRC,
    headers, payload, CRC]. Each frame's :event-type header names its JSON payload."""
    out, at = [], 0
    while at + 16 <= len(data):
        total, size = struct.unpack_from(">II", data, at)
        if total < 16 or at + total > len(data):
            break
        h, end, named = at + 12, at + 12 + size, {}
        while h < end:
            name_length = data[h]
            name = data[h + 1:h + 1 + name_length].decode("utf-8", "replace")
            h += 1 + name_length
            kind = data[h]
            h += 1
            if kind == 7:
                (n,) = struct.unpack_from(">H", data, h)
                named[name] = data[h + 2:h + 2 + n].decode("utf-8", "replace")
                h += 2 + n
            elif kind == 6:
                h += 2 + struct.unpack_from(">H", data, h)[0]
            elif kind in _HEADER_SIZES:
                h += _HEADER_SIZES[kind]
            else:
                break
        payload = parse(data[end:at + total - 4].decode("utf-8", "replace"))
        out.append({"type": first(named.get(":event-type"), named.get(":exception-type")), "payload": payload})
        at += total
    return out


def converse_stream(frames):
    """Bedrock ConverseStream, put back together as the one Converse answer it streamed."""
    content, stop, usage = {}, None, None
    for frame in frames:
        p, kind = frame["payload"], frame["type"]
        if not isinstance(p, dict):
            continue
        i = first(p.get("contentBlockIndex"), 0)
        if kind == "contentBlockStart" and truthy(get(p, "start", "toolUse")):
            content[i] = {"toolUse": {**p["start"]["toolUse"], "input": ""}}
        elif kind == "contentBlockDelta":
            delta = p.get("delta")
            if isinstance(delta, dict) and "text" in delta:
                content[i] = {"text": text(get(content.get(i), "text")) + text(delta["text"])}
            elif truthy(get(delta, "toolUse")):
                block = content.setdefault(i, {"toolUse": {"input": ""}})
                block["toolUse"]["input"] += text(delta["toolUse"].get("input"))
        elif kind == "messageStop":
            stop = p.get("stopReason")
        elif kind == "metadata":
            usage = p.get("usage")
    blocks = [content[i] for i in sorted(k for k in content if isinstance(k, int) and k >= 0)]
    for b in blocks:
        use = b.get("toolUse")
        if isinstance(use, dict) and isinstance(use.get("input"), str):
            use["input"] = first(parse(use["input"]), use["input"])
    return {"output": {"message": {"role": "assistant", "content": blocks}}, "stopReason": stop, "usage": usage}


def invoke_stream(frames):
    """InvokeModelWithResponseStream: each chunk's bytes are the provider's own stream event."""
    out = []
    for f in frames:
        encoded = get(f, "payload", "bytes")
        if f["type"] == "chunk" and isinstance(encoded, str) and encoded:
            event = parse(base64.b64decode(encoded + "=" * (-len(encoded) % 4)).decode("utf-8", "replace"))
            if truthy(event):
                out.append(event)
    return out


def _content(v):
    if isinstance(v, str):
        return v
    return "".join(text(get(c, "text")) for c in v) if isinstance(v, list) else ""


def _chat(model, said, finish, usage, calls=None):
    message = {"role": "assistant", "content": said}
    if isinstance(calls, list) and calls:
        message["tool_calls"] = calls
    return {"model": model, "choices": [{"message": message, "finish_reason": finish}], "usage": usage}


def _tokens(t):
    return {"prompt_tokens": get(t, "input_tokens"), "completion_tokens": get(t, "output_tokens")}


def cohere(p, body, stream):
    """Cohere's own chat: version 2 (messages) and version 1 (message and chat_history), whole or streamed."""
    if isinstance(p.get("messages"), list):
        return _cohere_v2(p, body, stream)
    history = [{"role": _role(get(m, "role")), "content": first(get(m, "message"), get(m, "text"), "")} for m in first(p.get("chat_history"), [])]
    params = {"model": p.get("model"), "messages": ([{"role": "system", "content": p["preamble"]}] if truthy(p.get("preamble")) else []) + history + [{"role": "user", "content": p.get("message")}]}
    if stream:
        lines = [l for l in map(parse, body.split("\n")) if truthy(l)]
        end = next((l for l in lines if get(l, "event_type") == "stream-end"), None)
        r = first(get(end, "response"), {"text": "".join(text(get(l, "text")) for l in lines if get(l, "event_type") == "text-generation")})
    else:
        r = parse(body)
    if not isinstance(r, dict):
        return {"api": "openai.chat", "params": params, "result": None}
    tokens = first(get(r, "meta", "tokens"), get(r, "meta", "billed_units"), {})
    return {"api": "openai.chat", "params": params, "result": _chat(p.get("model"), first(r.get("text"), ""), r.get("finish_reason"), _tokens(tokens))}


def _role(role):
    said = text(role)
    return "assistant" if _ASSISTANT.fullmatch(said) else "system" if _SYSTEM.fullmatch(said) else "user"


def _cohere_v2(p, body, stream):
    params = {**p, "messages": [{**m, "content": _content(m.get("content"))} for m in p["messages"] if isinstance(m, dict)]}
    if not stream:
        r = parse(body)
        if not isinstance(r, dict):
            return {"api": "openai.chat", "params": params, "result": None}
        return {"api": "openai.chat", "params": params, "result": _chat(p.get("model"), _content(get(r, "message", "content")), r.get("finish_reason"), _tokens(get(r, "usage", "tokens")), get(r, "message", "tool_calls"))}
    said, finish, usage, calls = "", None, {}, {}
    for e in events(body):
        kind = get(e, "type")
        if kind == "content-delta":
            said += text(get(e, "delta", "message", "content", "text"))
        elif kind == "tool-call-start":
            call = get(e, "delta", "message", "tool_calls")
            function = get(call, "function")
            calls[first(e.get("index"), len(calls))] = {**(call if isinstance(call, dict) else {}), "function": dict(function) if isinstance(function, dict) else {}}
        elif kind == "tool-call-delta" and calls.get(first(e.get("index"), 0)):
            function = calls[first(e.get("index"), 0)]["function"]
            function["arguments"] = text(function.get("arguments")) + text(get(e, "delta", "message", "tool_calls", "function", "arguments"))
        elif kind == "message-end":
            finish, usage = get(e, "delta", "finish_reason"), first(get(e, "delta", "usage", "tokens"), {})
    made = [calls[i] for i in sorted(k for k in calls if isinstance(k, int))]
    return {"api": "openai.chat", "params": params, "result": _chat(p.get("model"), said, finish, _tokens(usage), made)}


def completion(p, body, stream, model):
    """A prompt in, text out: OpenAI's legacy completions, Ollama's generate, Hugging Face TGI and its
    hosted Inference API, and Bedrock InvokeModel for Llama, Mistral, Titan and Command."""
    prompt = first(p.get("prompt"), p.get("inputs"), p.get("inputText"), p.get("message"))
    asked = "\n".join(text(x) for x in prompt) if isinstance(prompt, list) else text(prompt)
    params = {"model": first(p.get("model"), model), "messages": ([{"role": "system", "content": p["system"]}] if truthy(p.get("system")) else []) + [{"role": "user", "content": asked}]}
    said, finish, usage = "", None, {}
    if stream:
        lines = events(body) or [l for l in map(parse, body.split("\n")) if truthy(l)]
        for e in lines:
            said += text(first(get(e, "choices", 0, "text"), get(e, "response"), get(e, "token", "text"), get(e, "generation"), get(e, "outputText"), get(e, "outputs", 0, "text"), ""))
            finish = first(get(e, "choices", 0, "finish_reason"), get(e, "done_reason"), get(e, "details", "finish_reason"), get(e, "stop_reason"), finish)
            if truthy(get(e, "usage")):
                usage = e["usage"]
            if get(e, "generated_text") is not None and not said:
                said = e["generated_text"]
    else:
        r = parse(body)
        one = r[0] if isinstance(r, list) and r else r
        said = text(first(get(one, "choices", 0, "text"), get(one, "response"), get(one, "generated_text"), get(one, "generation"), get(one, "outputs", 0, "text"), get(one, "results", 0, "outputText"), get(one, "text"), ""))
        finish = first(get(one, "choices", 0, "finish_reason"), get(one, "done_reason"), get(one, "stop_reason"), get(one, "details", "finish_reason"))
        usage = first(get(one, "usage"), {"prompt_tokens": first(get(one, "prompt_eval_count"), get(one, "prompt_token_count")), "completion_tokens": first(get(one, "eval_count"), get(one, "generation_token_count"))})
    return {"api": "openai.chat", "params": params, "result": _chat(params["model"], said, finish, usage)}
