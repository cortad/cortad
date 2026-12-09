"""A realtime socket's events, read on the flush into the model call its latest answer was, as
js/capture/realtime.mjs: the session's instructions and tools, the conversation so far (typed or
spoken, as transcribed), the answer and its tool calls, and the tokens. Earlier answers on the socket
are the history."""

import json

from .body import parse, truthy
from .protocols import first, get, text


def read_realtime(call):
    read = _gemini if call.api == "realtime.gemini" else _openai
    model, instructions, tools, history, answer = read([(out, e) for out, e in ((out, parse(data)) for out, data in call.events) if truthy(e)])
    if not answer:
        return None
    model = first(model, call.model)
    messages = ([{"role": "system", "content": instructions}] if truthy(instructions) else []) + history
    params = {"model": model, "messages": messages}
    if isinstance(tools, list) and tools:
        params["tools"] = tools
    return {"api": "openai.chat", "params": params, "result": {"model": model, "choices": [{"message": _message(answer), "finish_reason": answer["finish"]}], "usage": answer["usage"]}}


def _said(parts):
    if isinstance(parts, list):
        return "".join(text(first(get(p, "text"), get(p, "transcript"), "")) for p in parts)
    return parts if isinstance(parts, str) else ""


def _message(answer):
    out = {"role": "assistant", "content": answer["text"]}
    if answer["calls"]:
        out["tool_calls"] = answer["calls"]
    return out


def _stringify(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _openai(events):
    model = instructions = tools = answer = None
    history = []
    for out, e in events:
        kind = get(e, "type")
        if out and kind == "session.update":
            s = first(get(e, "session"), {})
            model, instructions, tools = first(get(s, "model"), model), first(get(s, "instructions"), instructions), first(get(s, "tools"), tools)
        elif not out and kind in ("session.created", "session.updated"):
            model, instructions, tools = first(model, get(e, "session", "model")), first(instructions, get(e, "session", "instructions")), first(tools, get(e, "session", "tools"))
        elif out and kind == "conversation.item.create":
            item = first(get(e, "item"), {})
            if get(item, "type") == "function_call_output":
                history.append({"role": "tool", "tool_call_id": get(item, "call_id"), "content": get(item, "output")})
            elif get(item, "type") == "message" or truthy(get(item, "role")):
                history.append({"role": first(get(item, "role"), "user"), "content": _said(get(item, "content"))})
        elif not out and kind == "conversation.item.input_audio_transcription.completed":
            history.append({"role": "user", "content": first(get(e, "transcript"), "")})
        elif not out and kind == "response.done":
            output = first(get(e, "response", "output"), [])
            answer = {
                "text": "".join(_said(get(o, "content")) for o in output if get(o, "type") == "message"),
                "calls": [{"id": get(o, "call_id"), "type": "function", "function": {"name": get(o, "name"), "arguments": get(o, "arguments")}} for o in output if get(o, "type") == "function_call"],
                "finish": get(e, "response", "status"),
                "usage": {"prompt_tokens": get(e, "response", "usage", "input_tokens"), "completion_tokens": get(e, "response", "usage", "output_tokens")},
            }
            history.append(_message(answer))
    return _settled(model, instructions, tools, history, answer)


def _gemini(events):
    model = instructions = tools = answer = None
    history = []
    now = {"text": "", "calls": [], "usage": {}}
    for out, e in events:
        if out and truthy(get(e, "setup")):
            setup = e["setup"]
            model, instructions, tools = get(setup, "model"), _said(get(setup, "systemInstruction", "parts")), get(setup, "tools")
        elif out and truthy(_either(e, "clientContent", "client_content")):
            for t in first(get(_either(e, "clientContent", "client_content"), "turns"), []):
                history.append({"role": "assistant" if get(t, "role") == "model" else "user", "content": _said(get(t, "parts"))})
        elif out and truthy(_either(e, "toolResponse", "tool_response")):
            for r in first(get(_either(e, "toolResponse", "tool_response"), "functionResponses"), []):
                history.append({"role": "tool", "tool_call_id": first(get(r, "id"), get(r, "name")), "content": _stringify(r["response"]) if isinstance(r, dict) and "response" in r else None})
        elif not out and truthy(get(e, "toolCall")):
            for f in first(get(e, "toolCall", "functionCalls"), []):
                now["calls"].append({"id": first(get(f, "id"), get(f, "name")), "type": "function", "function": {"name": get(f, "name"), "arguments": _stringify(first(get(f, "args"), {}))}})
        elif not out and truthy(get(e, "usageMetadata")):
            # Usage can come after the turn it counts: it belongs to the answer still being written, else the last one.
            u = e["usageMetadata"]
            owner = now if now["text"] or now["calls"] or not answer else answer
            owner["usage"] = {"prompt_tokens": get(u, "promptTokenCount"), "completion_tokens": first(get(u, "responseTokenCount"), get(u, "candidatesTokenCount"))}
        s = get(e, "serverContent") if not out else None
        if truthy(s):
            heard = get(s, "inputTranscription", "text")
            if truthy(heard):
                history.append({"role": "user", "content": heard})
            now["text"] += _said(get(s, "modelTurn", "parts")) + text(first(get(s, "outputTranscription", "text"), ""))
            if truthy(get(s, "turnComplete")):
                answer = {**now, "finish": "turn_complete"}
                history.append(_message(answer))
                now = {"text": "", "calls": [], "usage": {}}
    return _settled(model, instructions, tools, history, answer)


def _either(e, camel, snake):
    """A client message's field by either name the protocol accepts: the JavaScript SDK writes camel
    case, google-genai for Python snake case."""
    return first(get(e, camel), get(e, snake))


def _settled(model, instructions, tools, history, answer):
    """Each answer joins the history as it finishes, in order; the latest is the call's own output."""
    if answer:
        history.pop()
    return model, instructions, tools, history, answer
