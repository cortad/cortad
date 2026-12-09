"""A model call seen on the network, read back into what an SDK would have sent and received, as
js/capture/read.mjs: the request's JSON is the params, the response's JSON is the result, and a
stream's events are its chunks. shapes.py then reads them as it reads a wrapped client's. Runs on the
wire's thread."""

import json
import re
import zlib

from .body import events, parse
from .match import model_in_path
from .protocols import cohere, completion, converse_stream, event_stream, first, get, invoke_stream

_MOST_DECODED = 16 * 1024 * 1024
_PIECE = 16 * 1024
_IMAGE = re.compile(r"data:[\w/+.-]+;base64,", re.ASCII)
_BASE64 = re.compile(r"[A-Za-z0-9+/=\s]+")
_STREAMED = (":streamGenerateContent", ":streamRawPredict", "-stream", "_stream")


def read_http(call):
    h = call.http
    if call.api == "google.grpc":
        return _grpc(call)
    body = _bytes(h["sent"], h.get("sent_chunked")).decode("utf-8", "replace")
    params = parse(body)
    if not isinstance(params, dict) or not _LOOKS.get(call.api, _no)(params):
        return None
    model = model_in_path(call.path)
    if model and not params.get("model"):
        params["model"] = model
    raw = _decoded(_bytes(h["got"], h.get("chunked")), h["encoding"])
    got = raw.decode("utf-8", "replace")
    if h["status"] >= 400:
        answer = parse(got)
        message = first(get(answer, "error", "message"), get(answer, "message"), got[:300] or f"HTTP {h['status']}")
        return {"params": _strip(params), "result": None, "body": body, "error": {"name": "HTTPError", "message": message, "status": h["status"]}}
    kind = h["type"] or ""
    stream = "event-stream" in kind or "eventstream" in kind or "ndjson" in kind or params.get("stream") is True or call.path.endswith(_STREAMED)
    read = _READ.get(call.api, _plain)
    out = read(_strip(params), got, stream, raw, model)
    out["body"] = body
    return out


def _no(p):
    return False


def _number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _prompted(p):
    return any(isinstance(p.get(k), str) for k in ("prompt", "inputs", "inputText", "message")) or isinstance(p.get("prompt"), list)


def _messages(p):
    return isinstance(p.get("messages"), list)


# What a request said to the model, recognizable from its own fields.
_LOOKS = {
    "openai.chat": _messages,
    "openai.responses": lambda p: isinstance(p.get("model"), str) and isinstance(p.get("input"), (str, list)),
    "anthropic.messages": lambda p: _messages(p) and _number(p.get("max_tokens")),
    "google.generate": lambda p: isinstance(p.get("contents"), list),
    "ollama.chat": lambda p: isinstance(p.get("model"), str) and _messages(p),
    "bedrock.converse": _messages,
    "bedrock.invoke": lambda p: _messages(p) or _prompted(p),
    "vertex.raw": _messages,
    "cohere.chat": lambda p: _messages(p) or isinstance(p.get("message"), str),
    "completion": lambda p: _messages(p) or _prompted(p),
}


def _anthropic_shaped(p):
    if isinstance(p.get("anthropic_version"), str):
        return True
    return _number(p.get("max_tokens")) and _messages(p) and not any(isinstance(get(m, "content"), str) and get(m, "role") == "system" for m in p["messages"])


def _whole_or_chunks(p, body, stream, api=None):
    out = {"params": p, "chunks": events(body)} if stream else {"params": p, "result": parse(body)}
    if api:
        out["api"] = api
    return out


def _plain(p, body, stream, raw, model):
    return _whole_or_chunks(p, body, stream)


def _bedrock_converse(p, body, stream, raw, model):
    """Converse whole, or ConverseStream put back together."""
    return {"params": p, "result": converse_stream(event_stream(raw)) if stream else parse(body)}


def _bedrock_invoke(p, body, stream, raw, model):
    """InvokeModel, in the body of whichever model it names."""
    chunks = invoke_stream(event_stream(raw)) if stream else None
    if _anthropic_shaped(p):
        return {"api": "anthropic.messages", "params": p, "chunks": chunks} if stream else {"api": "anthropic.messages", "params": p, "result": parse(body)}
    if _messages(p):
        # Amazon Nova: Converse's own shape, its stream events keyed by type.
        frames = [{"type": k, "payload": v} for c in chunks if isinstance(c, dict) for k, v in c.items()] if stream else None
        return {"api": "bedrock.converse", "params": p, "result": converse_stream(frames) if stream else parse(body)}
    lines = "\n".join(json.dumps(c, ensure_ascii=False, separators=(",", ":")) for c in chunks) if stream else body
    return completion(p, lines, stream, model)


def _vertex_raw(p, body, stream, raw, model):
    """Vertex's rawPredict carries the publisher's own body: Anthropic's, or an OpenAI-style one."""
    return _whole_or_chunks(p, body, stream, "anthropic.messages" if _anthropic_shaped(p) else "openai.chat")


def _completion(p, body, stream, raw, model):
    if _messages(p):
        return _whole_or_chunks(p, body, stream, "openai.chat")
    return completion(p, body, stream, model)


_GOOGLE_CONFIG = ("systemInstruction", "tools", "toolConfig", "safetySettings")


def _google(p, body, stream, raw, model):
    params = _google_params(p)
    if not stream:
        return {"params": params, "result": parse(body)}
    parsed = parse(body)
    return {"params": params, "chunks": parsed if isinstance(parsed, list) else events(body)}


def _google_params(p):
    """Google's REST body keeps its settings beside the contents; the SDK's shape nests them in config."""
    given = p.get("generationConfig")
    config = dict(given) if isinstance(given, dict) else {}
    config.update((k, p[k]) for k in _GOOGLE_CONFIG if k in p)
    params = {k: v for k, v in p.items() if k not in _GOOGLE_CONFIG and k not in ("contents", "generationConfig")}
    params.update(contents=p["contents"], config=config)
    return params


def _grpc(call):
    """Gemini and Vertex over gRPC: the messages grpcio carried, as the REST JSON each mirrors. protobuf
    is there whenever grpcio carried a call."""
    from google.protobuf.json_format import MessageToDict

    h = call.http
    if not h["sent"]:
        return None
    params = MessageToDict(getattr(h["sent"][0], "_pb", h["sent"][0]))
    if not isinstance(params.get("contents"), list):
        return None
    model = params.get("model")
    if isinstance(model, str) and "models/" in model:
        params["model"] = model[model.rindex("models/") + 7:]
    for k, v in (params.get("generationConfig") or {}).items():
        if isinstance(v, float):
            params["generationConfig"][k] = float(f"{v:.7g}")  # float32 on the wire: 0.7, never 0.699999988
    answers = [MessageToDict(getattr(m, "_pb", m)) for m in h["got"]]
    out = {"api": "google.generate", "params": _google_params(_strip(params)), "body": json.dumps(params)}
    if call.path.endswith("/StreamGenerateContent"):
        out["chunks"] = answers
    else:
        out["result"] = answers[0] if answers else None
    return out


def _ollama(p, body, stream, raw, model):
    """Ollama's own chat answers in lines of JSON; read as the OpenAI chat it stands beside."""
    lines = [line for line in map(parse, body.split("\n")) if isinstance(line, dict)]
    if not lines:
        return {"api": "openai.chat", "params": p, "result": None}
    said = [line.get("message") if isinstance(line.get("message"), dict) else {} for line in lines]
    content = "".join(str(m["content"]) for m in said if m.get("content") is not None)
    functions = [t.get("function") or {} for m in said for t in m.get("tool_calls") or []]
    tool_calls = [{"id": f"call_{i}", "type": "function", "function": {"name": f.get("name"), "arguments": _compact({} if f.get("arguments") is None else f["arguments"])}} for i, f in enumerate(functions)]
    message = {"role": "assistant", "content": content, **({"tool_calls": tool_calls} if tool_calls else {})}
    last = lines[-1]
    usage = {"prompt_tokens": last.get("prompt_eval_count"), "completion_tokens": last.get("eval_count")}
    return {"api": "openai.chat", "params": p, "result": {"model": first(last.get("model"), p.get("model")), "choices": [{"message": message, "finish_reason": last.get("done_reason")}], "usage": usage}}


def _compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


_READ = {
    "bedrock.converse": _bedrock_converse,
    "bedrock.invoke": _bedrock_invoke,
    "vertex.raw": _vertex_raw,
    "cohere.chat": lambda p, body, stream, raw, model: cohere(p, body, stream),
    "completion": _completion,
    "google.generate": _google,
    "ollama.chat": _ollama,
}


def _bytes(parts, chunked=False):
    """The parts kept, joined: strings as UTF-8, and a body sent or read in HTTP chunks, unchunked."""
    if not parts:
        return b""
    data = b"".join(p.encode("utf-8") if isinstance(p, str) else p for p in parts)
    return _dechunked(data) if chunked else data


def _dechunked(data):
    """HTTP/1.1 chunked framing, as http.client reads it: a hex size line, that many bytes, a line end."""
    out, at = [], 0
    while True:
        end = data.find(b"\n", at)
        if end < 0:
            break
        try:
            size = int(data[at:end].split(b";", 1)[0], 16)
        except ValueError:
            break
        if size <= 0:
            break
        out.append(data[end + 1:end + 1 + size])
        at = end + 1 + size + 2
    return b"".join(out)


def _decoded(data, encoding):
    """Where the server compressed what it sent, decompressed, within a cap. Unreadable comes back empty."""
    how = (encoding or "").strip().lower()
    if not how or how == "identity" or not data:
        return data
    try:
        out = _DECODERS[how](data) if how in _DECODERS else None
    except Exception:
        return b""
    return b"" if out is None or len(out) > _MOST_DECODED else out


def _zlib(data, wbits):
    return zlib.decompressobj(wbits).decompress(data, _MOST_DECODED + 1)


def _zstd(data):
    try:
        from compression import zstd
    except ImportError:
        import zstandard  # what urllib3 and httpx asked for zstd with, when the app has it

        return zstandard.ZstdDecompressor().stream_reader(data).read(_MOST_DECODED + 1)
    return zstd.ZstdDecompressor().decompress(data, _MOST_DECODED + 1)


def _brotli(data):
    """Brotli has no decoder in the standard library; an app sent brotli has brotli or brotlicffi
    installed, since its client only asks for brotli when one is. Fed in pieces, so a body that would
    decompress past the cap stops near it."""
    try:
        import brotli
    except ImportError:
        import brotlicffi as brotli
    decoder, out, size = brotli.Decompressor(), [], 0
    for at in range(0, len(data), _PIECE):
        piece = decoder.process(data[at:at + _PIECE])
        out.append(piece)
        size += len(piece)
        if size > _MOST_DECODED:
            return None
    return b"".join(out)


_DECODERS = {
    "gzip": lambda d: _zlib(d, 31), "x-gzip": lambda d: _zlib(d, 31), "deflate": lambda d: _zlib(d, 15),
    "zstd": _zstd, "br": _brotli,
}


def _strip(value, key=None):
    """Images and audio sent inline go out as their size, never their bytes."""
    if isinstance(value, str):
        if len(value) > 2048 and (_IMAGE.match(value) or (key == "data" and _BASE64.fullmatch(value, 0, 2048))):
            return f"[inline {int(len(value) * 3 / 4 / 1024 + 0.5)} KB]"
        return value
    if isinstance(value, list):
        return [_strip(v) for v in value]
    if isinstance(value, dict):
        return {k: _strip(v, k) for k, v in value.items()}
    return value
