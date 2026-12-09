"""Each provider's call read into one shape, and its streams put back together into the single response
it would have returned, as the READ and REDUCE tables of js/shapes.mjs."""

import json

from . import infer


def _json(text):
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return text


def _omit(d, keys):
    return {k: v for k, v in (d or {}).items() if k not in keys and not callable(v)}


def _list(v):
    return [] if v is None else v if isinstance(v, list) else [v]


def _system(s):
    return [] if s in (None, "") else [{"role": "system", "content": s}]


def _sum(*n):
    return sum(x or 0 for x in n) if any(isinstance(x, int) for x in n) else None


def _openai_chat(p, r):
    r = r or {}
    output = [c.get("message") for c in r.get("choices") or []]
    u = r.get("usage") or {}
    messages = _list(p.get("messages"))
    return {
        "model": r.get("model") or p.get("model"), "settings": _omit(p, ("messages", "tools", "functions", "model", "stream", "stream_options")),
        "messages": messages, "tools": p.get("tools") or p.get("functions"), "output": output,
        "usage": {"input": u.get("prompt_tokens"), "output": u.get("completion_tokens"), "cached": (u.get("prompt_tokens_details") or {}).get("cached_tokens"), "reasoning": (u.get("completion_tokens_details") or {}).get("reasoning_tokens")},
        "finish": ((r.get("choices") or [{}])[0]).get("finish_reason"),
        "requested": [{"id": t.get("id"), "name": (t.get("function") or {}).get("name"), "arguments": _json((t.get("function") or {}).get("arguments"))} for m in output for t in (m or {}).get("tool_calls") or []],
        "results": [{"id": m.get("tool_call_id"), "result": m.get("content")} for m in messages if isinstance(m, dict) and m.get("role") == "tool"],
    }


def _openai_responses(p, r):
    r = r or {}
    given = p.get("input")
    items = [{"role": "user", "content": given}] if isinstance(given, str) else _list(given)
    output = r.get("output") or []
    u = r.get("usage") or {}
    return {
        "model": r.get("model") or p.get("model"), "settings": _omit(p, ("input", "instructions", "tools", "model", "stream")),
        "messages": _system(p.get("instructions")) + items, "tools": p.get("tools"), "output": output,
        "usage": {"input": u.get("input_tokens"), "output": u.get("output_tokens"), "cached": (u.get("input_tokens_details") or {}).get("cached_tokens"), "reasoning": (u.get("output_tokens_details") or {}).get("reasoning_tokens")},
        "finish": (r.get("incomplete_details") or {}).get("reason") or r.get("status"),
        "requested": [{"id": i.get("call_id"), "name": i.get("name"), "arguments": _json(i.get("arguments"))} for i in output if i.get("type") == "function_call"],
        "results": [{"id": i.get("call_id"), "result": i.get("output")} for i in items if isinstance(i, dict) and i.get("type") == "function_call_output"],
    }


def _anthropic(p, r):
    content = (r or {}).get("content") or []
    u = (r or {}).get("usage") or {}
    messages = _list(p.get("messages"))
    blocks = [b for m in messages if isinstance(m, dict) and m.get("role") == "user" and isinstance(m.get("content"), list) for b in m["content"]]
    usage = {"input": _sum(u.get("input_tokens"), u.get("cache_read_input_tokens"), u.get("cache_creation_input_tokens")), "output": u.get("output_tokens"), "cached": u.get("cache_read_input_tokens")}
    return {
        "model": (r or {}).get("model") or p.get("model"), "settings": _omit(p, ("messages", "system", "tools", "model", "stream")),
        "messages": _system(p.get("system")) + messages, "tools": p.get("tools"), "output": [{"role": "assistant", "content": content}] if r else [],
        "usage": {k: v for k, v in usage.items() if v is not None}, "finish": (r or {}).get("stop_reason"),
        "requested": [{"id": b.get("id"), "name": b.get("name"), "arguments": b.get("input")} for b in content if b.get("type") == "tool_use"],
        "results": [{"id": b.get("tool_use_id"), "result": b.get("content"), "error": b.get("content") if b.get("is_error") else None} for b in blocks if isinstance(b, dict) and b.get("type") == "tool_result"],
    }


def _google(p, r):
    config = p.get("config") or {}
    given = p.get("contents")
    contents = [{"role": "user", "parts": [{"text": given}]}] if isinstance(given, str) else _list(given)
    output = [c.get("content") for c in ((r or {}).get("candidates") or [])[:1]]
    u = (r or {}).get("usageMetadata") or {}
    parts = lambda xs: [x for c in xs if isinstance(c, dict) for x in c.get("parts") or []]
    usage = {"input": u.get("promptTokenCount"), "output": u.get("candidatesTokenCount"), "cached": u.get("cachedContentTokenCount"), "reasoning": u.get("thoughtsTokenCount")}
    return {
        "model": (r or {}).get("modelVersion") or p.get("model"), "settings": _omit(config, ("tools", "systemInstruction", "system_instruction", "httpOptions", "http_options")),
        "messages": _system(config.get("systemInstruction") or config.get("system_instruction")) + contents, "tools": config.get("tools"), "output": output,
        "usage": {k: v for k, v in usage.items() if v is not None}, "finish": (((r or {}).get("candidates") or [{}])[0]).get("finishReason"),
        "requested": [{"id": x["functionCall"].get("id") or x["functionCall"].get("name"), "name": x["functionCall"].get("name"), "arguments": x["functionCall"].get("args")} for x in parts(output) if x.get("functionCall")],
        "results": [{"id": x["functionResponse"].get("id") or x["functionResponse"].get("name"), "result": x["functionResponse"].get("response")} for x in parts(contents) if x.get("functionResponse")],
    }


def _bedrock(p, r):
    """Bedrock's Converse: content blocks of text, toolUse and toolResult, system beside the messages."""
    r = r or {}
    message = (r.get("output") or {}).get("message")
    output = [message] if message else []
    u = r.get("usage") or {}
    messages = _list(p.get("messages"))
    usage = {"input": u.get("inputTokens"), "output": u.get("outputTokens"), "cached": u.get("cacheReadInputTokens")}
    uses = [b["toolUse"] for b in _blocks(output) if b.get("toolUse")]
    results = [b["toolResult"] for b in _blocks(messages) if b.get("toolResult")]
    return {
        "model": p.get("model"), "settings": {**(p.get("inferenceConfig") or {}), **(p.get("additionalModelRequestFields") or {})},
        "messages": _system(infer.plain(p.get("system"))) + messages, "tools": (p.get("toolConfig") or {}).get("tools"), "output": output,
        "usage": {k: v for k, v in usage.items() if v is not None}, "finish": r.get("stopReason"),
        "requested": [{"id": t.get("toolUseId"), "name": t.get("name"), "arguments": t.get("input")} for t in uses],
        "results": [{"id": t.get("toolUseId"), "result": t.get("content"), "error": t.get("content") if t.get("status") == "error" else None} for t in results],
    }


def _blocks(messages):
    return [b for m in messages if isinstance(m, dict) and isinstance(m.get("content"), list) for b in m["content"] if isinstance(b, dict)]


READ = {"openai.chat": _openai_chat, "openai.responses": _openai_responses, "anthropic.messages": _anthropic, "google.generate": _google, "bedrock.converse": _bedrock}


def _chat_chunks(chunks):
    message, calls, model, usage, finish = {"role": "assistant", "content": ""}, {}, None, None, None
    for c in chunks:
        model = model or c.get("model")
        usage = c.get("usage") or usage
        choice = next((x for x in c.get("choices") or [] if (x.get("index") or 0) == 0), None)
        if not choice:
            continue
        d = choice.get("delta") or {}
        if d.get("content"):
            message["content"] += d["content"]
        if d.get("refusal"):
            message["refusal"] = message.get("refusal", "") + d["refusal"]
        for t in d.get("tool_calls") or []:
            slot = calls.setdefault(t.get("index") or 0, {"id": t.get("id"), "type": "function", "function": {"name": "", "arguments": ""}})
            slot["id"] = t.get("id") or slot["id"]
            f = t.get("function") or {}
            slot["function"]["name"] += f.get("name") or ""
            slot["function"]["arguments"] += f.get("arguments") or ""
        finish = choice.get("finish_reason") or finish
    if calls:
        message["tool_calls"] = [calls[i] for i in sorted(calls)]
    return {"model": model, "usage": usage, "choices": [{"message": message, "finish_reason": finish}]}


def _responses_events(events):
    done = [e for e in events if e.get("type") in ("response.completed", "response.incomplete", "response.failed")]
    return done[-1].get("response") if done else None


def _anthropic_events(events):
    message = None
    for e in events:
        kind = e.get("type")
        if kind == "message_start":
            message = {**e["message"], "content": []}
        if message is None:
            continue
        if kind == "content_block_start":
            blocks = message["content"]
            blocks.extend([None] * (e["index"] + 1 - len(blocks)))
            blocks[e["index"]] = dict(e["content_block"])
        elif kind == "content_block_delta":
            _delta(message["content"][e["index"]] if e["index"] < len(message["content"]) else None, e.get("delta"))
        elif kind == "message_delta":
            message.update(e.get("delta") or {})
            message["usage"] = {**(message.get("usage") or {}), **{k: v for k, v in (e.get("usage") or {}).items() if v is not None}}
    for b in (message or {}).get("content") or []:
        if b and "json" in b:
            b["input"] = _json(b.pop("json"))
    return message


def _delta(block, d):
    if not block or not d:
        return
    kind = d.get("type")
    if kind == "text_delta":
        block["text"] = block.get("text", "") + d.get("text", "")
    elif kind == "input_json_delta":
        block["json"] = block.get("json", "") + d.get("partial_json", "")
    elif kind == "thinking_delta":
        block["thinking"] = block.get("thinking", "") + d.get("thinking", "")
    elif kind == "signature_delta":
        block["signature"] = d.get("signature")
    elif kind == "citations_delta":
        block.setdefault("citations", []).append(d.get("citation"))


def _google_chunks(chunks):
    parts, model, usage, finish = [], None, None, None
    for c in chunks:
        model = model or c.get("modelVersion")
        usage = c.get("usageMetadata") or usage
        candidate = (c.get("candidates") or [None])[0] or {}
        finish = candidate.get("finishReason") or finish
        for part in (candidate.get("content") or {}).get("parts") or []:
            last = parts[-1] if parts else None
            if isinstance(part.get("text"), str) and last and isinstance(last.get("text"), str) and len(part) == len(last) and bool(part.get("thought")) == bool(last.get("thought")):
                last["text"] += part["text"]
            else:
                parts.append(dict(part))
    return {"modelVersion": model, "usageMetadata": usage, "candidates": [{"content": {"role": "model", "parts": parts}, "finishReason": finish}]}


REDUCE = {"openai.chat": _chat_chunks, "openai.responses": _responses_events, "anthropic.messages": _anthropic_events, "google.generate": _google_chunks}
