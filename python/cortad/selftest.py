"""Run by cortad verify from the project's own .cortad/ folder, with the project's own interpreter, so
every import below resolves to the project's installed packages. A stand-in model server and a stand-in
Cortad answer on this machine; one request to a WSGI server calls each client library the project has,
JSON and streamed; the turn Cortad would receive is checked call by call. Prints one JSON line. Nothing
leaves this machine, and nothing is installed. As js/selftest.mjs."""

import asyncio
import gzip
import importlib.util
import json
import os
import re
import sys
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from wsgiref.simple_server import WSGIRequestHandler, make_server

ANSWER = "Deming is listening."
KEY = "ct_ing_selftest0000000000000000000000"
ASK = "Is Deming listening?"
MESSAGES = [{"role": "user", "content": ASK}]
TURNS = []


def sse(events, named=False):
    body = "".join((f"event: {e['type']}\n" if named else "") + f"data: {json.dumps(e)}\n\n" for e in events)
    return "text/event-stream", body + ("" if named else "data: [DONE]\n\n")


def chat_completions(body, model):
    base = {"id": "c", "created": 1, "model": model}
    if not body.get("stream"):
        return "application/json", json.dumps({**base, "object": "chat.completion", "choices": [{"index": 0, "message": {"role": "assistant", "content": ANSWER}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 5, "completion_tokens": 4, "total_tokens": 9}})
    chunk = {**base, "object": "chat.completion.chunk"}
    return sse([{**chunk, "choices": [{"index": 0, "delta": {"role": "assistant", "content": ANSWER}, "finish_reason": None}]}, {**chunk, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}])


def messages(body, model):
    message = {"id": "m", "type": "message", "role": "assistant", "model": model, "content": [{"type": "text", "text": ANSWER}], "stop_reason": "end_turn", "stop_sequence": None, "usage": {"input_tokens": 5, "output_tokens": 4}}
    if not body.get("stream"):
        return "application/json", json.dumps(message)
    return sse([
        {"type": "message_start", "message": {**message, "content": []}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": ANSWER}},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 4}},
        {"type": "message_stop"},
    ], named=True)


def generate_content(body, model):
    return "application/json", json.dumps({"candidates": [{"content": {"role": "model", "parts": [{"text": ANSWER}]}, "finishReason": "STOP", "index": 0}], "modelVersion": model, "usageMetadata": {"promptTokenCount": 5, "candidatesTokenCount": 4, "totalTokenCount": 9}})


def converse(body, model):
    return "application/json", json.dumps({"output": {"message": {"role": "assistant", "content": [{"text": ANSWER}]}}, "stopReason": "end_turn", "usage": {"inputTokens": 5, "outputTokens": 4, "totalTokens": 9}, "metrics": {"latencyMs": 1}})


def cohere_chat(body, model):
    return "application/json", json.dumps({"id": "c", "finish_reason": "COMPLETE", "message": {"role": "assistant", "content": [{"type": "text", "text": ANSWER}]}, "usage": {"billed_units": {"input_tokens": 5, "output_tokens": 4}, "tokens": {"input_tokens": 5, "output_tokens": 4}}})


# The stand-in's routes, by the part of the path that tells each provider's API apart.
ROUTES = [("/chat/completions", chat_completions), ("/v1/messages", messages), (":generateContent", generate_content), ("/converse", converse), ("/v2/chat", cohere_chat)]


class Stand(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.headers.get("content-encoding") == "gzip":
            raw = gzip.decompress(raw)
        body = json.loads(raw) if raw else {}
        if self.path.startswith("/api/v1/turns"):
            TURNS.extend(body.get("turns") or [])
            return self.reply("application/json", "{}")
        found = re.search(r"/models?/([^/:]+)", self.path)
        model = body.get("model") or (urllib.parse.unquote(found[1]) if found else "")
        route = next((r for part, r in ROUTES if part in self.path), None)
        if route:
            return self.reply(*route(body, model))
        self.send_error(404)

    def reply(self, kind, text):
        data = text.encode("utf-8")
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def serve(server):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}"


def chat_body(model):
    return {"model": model, "messages": MESSAGES}


def call_httpx(base, model):
    import httpx
    httpx.post(f"{base}/v1/chat/completions", json=chat_body(model)).raise_for_status()


def call_requests(base, model):
    import requests
    requests.post(f"{base}/v1/chat/completions", json=chat_body(model)).raise_for_status()


def call_aiohttp(base, model):
    import aiohttp

    async def go():
        async with aiohttp.ClientSession() as session:
            async with session.post(f"{base}/v1/chat/completions", json=chat_body(model)) as res:
                res.raise_for_status()
                await res.read()

    asyncio.run(go())


def call_urllib3(base, model):
    import urllib3
    urllib3.PoolManager().request("POST", f"{base}/v1/chat/completions", body=json.dumps(chat_body(model)), headers={"content-type": "application/json"})


def call_openai(base, model):
    import openai
    client = openai.OpenAI(api_key="sk-selftest", base_url=f"{base}/v1", max_retries=0)
    for _ in client.chat.completions.create(model=model, messages=MESSAGES, stream=True):
        pass


def call_anthropic(base, model):
    import anthropic
    client = anthropic.Anthropic(api_key="sk-ant-selftest", base_url=base, max_retries=0)
    for _ in client.messages.create(model=model, max_tokens=16, messages=MESSAGES, stream=True):
        pass


def call_boto3(base, model):
    import boto3
    from botocore.config import Config
    client = boto3.client("bedrock-runtime", region_name="us-east-1", endpoint_url=base, aws_access_key_id="selftest", aws_secret_access_key="selftest", config=Config(retries={"max_attempts": 0}))
    client.converse(modelId=model, messages=[{"role": "user", "content": [{"text": ASK}]}])


def call_google_genai(base, model):
    from google import genai
    client = genai.Client(api_key="selftest", http_options={"base_url": base})
    client.models.generate_content(model=model, contents=ASK)


def call_cohere(base, model):
    import cohere
    cohere.ClientV2(api_key="selftest", base_url=base).chat(model=model, messages=MESSAGES)


def call_litellm(base, model):
    import litellm
    litellm.completion(model=f"openai/{model}", messages=MESSAGES, api_base=f"{base}/v1", api_key="sk-selftest", num_retries=0)


# Each library, the module that says it is installed, and one call through it.
CLIENTS = [
    ("httpx", "httpx", call_httpx),
    ("requests", "requests", call_requests),
    ("aiohttp", "aiohttp", call_aiohttp),
    ("urllib3", "urllib3", call_urllib3),
    ("openai", "openai", call_openai),
    ("anthropic", "anthropic", call_anthropic),
    ("boto3", "boto3", call_boto3),
    ("google-genai", "google.genai", call_google_genai),
    ("cohere", "cohere", call_cohere),
    ("litellm", "litellm", call_litellm),
]


def installed(module):
    try:
        return importlib.util.find_spec(module) is not None
    except (ImportError, ValueError):
        return False


class Quiet(WSGIRequestHandler):
    def log_message(self, *args):
        pass


def main():
    base = serve(ThreadingHTTPServer(("127.0.0.1", 0), Stand))
    os.environ.update(CORTAD_URL=base, CORTAD_API_KEY=KEY)
    os.environ.pop("CORTAD_DISABLED", None)
    out = {"register": False, "libraries": []}
    try:
        import cortad.auto  # noqa: F401
        out["register"] = True
    except Exception as e:
        out["registerError"] = type(e).__name__
    present = [(name, call) for name, module, call in CLIENTS if installed(module)] if out["register"] else []

    def app(environ, start_response):
        for name, call in present:
            try:
                call(base, f"selftest-{name}")
            except Exception as e:
                out["libraries"].append({"name": name, "ok": False, "why": f"{type(e).__name__}: {e}"[:200]})
        start_response("200 OK", [("Content-Type", "text/event-stream")])
        return [f"data: {json.dumps({'content': ANSWER})}\n\n".encode("utf-8")]

    if out["register"]:
        wsgi = serve(make_server("127.0.0.1", 0, app, handler_class=Quiet))
        with urllib.request.urlopen(urllib.request.Request(f"{wsgi}/chat", data=b"", method="POST"), timeout=50) as res:
            res.read()
        time.sleep(0.1)
        from cortad import deming
        deming.flush()
    turn = next((t for t in TURNS if t.get("calls")), None)
    for name, _ in present:
        if any(l["name"] == name for l in out["libraries"]):
            continue
        call = next((c for c in (turn or {}).get("calls", []) if c.get("model") == f"selftest-{name}"), None)
        out["libraries"].append({"name": name, "ok": bool(call and ANSWER in json.dumps(call.get("output")))})
    out["turn"] = turn is not None
    out["delivered"] = ((turn or {}).get("delivered") or {}).get("text") == ANSWER
    sys.stdout.write(f"{json.dumps(out)}\n")
    sys.stdout.flush()
    os._exit(0)


if __name__ == "__main__":
    main()
