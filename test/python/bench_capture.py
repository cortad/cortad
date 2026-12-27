"""What `import cortad.auto` adds, measured where it runs, as test/bench-capture.mjs measures the register
line in Node: per incoming request (the turn opened around it, ASGI and WSGI, with a JSON body watched
as the app reads it), per outbound request outside and inside a turn, and per model call and streamed
chunk. Exits 1 when a figure is over its budget."""

import asyncio
import io
import json
import os
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))
os.environ.update(CORTAD_API_KEY="ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx", CORTAD_URL="http://127.0.0.1:9")

import cortad.auto  # noqa: E402,F401
from cortad.capture.budget import release  # noqa: E402
from cortad.capture.install import Guard  # noqa: E402
from cortad.capture.net import begin, got, sent  # noqa: E402
from cortad.capture.asgi import serve_asgi  # noqa: E402
from cortad.capture.wsgi import serve_wsgi  # noqa: E402
from cortad import deming  # noqa: E402
from cortad.scope import Scope  # noqa: E402
from cortad.state import context  # noqa: E402

# About three times what a laptop measures on Python 3.12, so a slower CI machine passes and a
# regression of the kind that matters (a scan, a copy, a lock per request) does not.
BUDGET_NS = {"asgi": 8_000, "wsgi": 8_000, "json": 10_000, "outside": 400, "inside": 2_500, "call": 5_000, "chunk": 800, "identify": 1_200}
GUARD = Guard("bench")


def per_op(rounds, n, op):
    samples = []
    for _ in range(rounds):
        t = time.perf_counter_ns()
        for _ in range(n):
            op()
        samples.append((time.perf_counter_ns() - t) / n)
    return statistics.median(samples)


def added(rounds, n, watched, bare):
    """The median, over rounds, of what watching adds to one op."""
    per_op(3, n, bare)
    per_op(3, n, watched)
    return statistics.median(per_op(1, n, watched) - per_op(1, n, bare) for _ in range(rounds))


# A request no model call is made for, as a server makes it.
SCOPE = {"type": "http", "method": "GET", "path": "/v1/items", "raw_path": b"/v1/items", "query_string": b"page=2", "headers": [(b"host", b"app.example.com"), (b"accept", b"*/*")]}


async def asgi_app(scope, receive, send):
    await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/json")]})
    await send({"type": "http.response.body", "body": b"{}"})


async def receive():
    return {"type": "http.request", "body": b""}


async def send(message):
    pass


def asgi_figure(rounds, n):
    async def times(op):
        t = time.perf_counter_ns()
        for _ in range(n):
            await op()
        return (time.perf_counter_ns() - t) / n

    async def main():
        watched = lambda: serve_asgi(asgi_app, SCOPE, receive, send, GUARD)
        bare = lambda: asgi_app(SCOPE, receive, send)
        await times(watched), await times(bare)
        return statistics.median([await times(watched) - await times(bare) for _ in range(rounds)])

    return asyncio.run(main())


def wsgi_app(environ, start_response):
    length = int(environ.get("CONTENT_LENGTH") or 0)
    if length:
        environ["wsgi.input"].read(length)
    start_response("200 OK", [("Content-Type", "application/json")])
    return [b"{}"]


def wsgi_request(body=b""):
    def request(app):
        environ = {"REQUEST_METHOD": "POST" if body else "GET", "PATH_INFO": "/v1/items", "QUERY_STRING": "page=2", "wsgi.input": io.BytesIO(body)}
        if body:
            environ.update(CONTENT_TYPE="application/json", CONTENT_LENGTH=str(len(body)))
        return app(environ, lambda status, headers: None)
    return request


def main():
    asked = json.dumps({"id": "c", "messages": [{"role": "user", "content": "Is my claim open?"}]}).encode()
    plain, json_body = wsgi_request(), wsgi_request(asked)
    watched = lambda environ, start_response: serve_wsgi(wsgi_app, environ, start_response, GUARD)
    figures = {
        "asgi": asgi_figure(15, 20_000),
        "wsgi": added(15, 20_000, lambda: plain(watched), lambda: plain(wsgi_app)),
        "json": added(15, 20_000, lambda: json_body(watched), lambda: json_body(wsgi_app)),
        "outside": per_op(15, 50_000, lambda: begin("GET", "https://api.example.com", "/v1/items?page=2")),
    }
    token = context.set(Scope())
    figures["inside"] = per_op(15, 20_000, lambda: begin("GET", "https://api.example.com", "/v1/items?page=2"))
    body = json.dumps({"model": "gpt-test", "messages": [{"role": "user", "content": "x" * 20_000}]}).encode()

    def call():
        c = begin("POST", "https://api.openai.com", "/v1/chat/completions")
        sent(c, body)
        release(c)

    figures["call"] = per_op(15, 2_000, call)
    c = begin("POST", "https://api.openai.com", "/v1/chat/completions")
    chunk = f"data: {json.dumps({'choices': [{'delta': {'content': 'word '}}]})}\n\n".encode()
    figures["chunk"] = per_op(15, 2_000, lambda: got(c, chunk))
    release(c)

    # A person named inside a turn, as an app does after sign-in: an id and one trait, a new person every
    # call, so the people held are full and turning over, the costliest case. The same loop without the
    # identify call is the bare side.
    count = iter(range(10**9))
    named = lambda: deming.identify(f"member-{next(count)}", {"plan": "pro"})
    unnamed = lambda: f"member-{next(count)}"
    figures["identify"] = added(15, 20_000, named, unnamed)
    context.reset(token)

    figures = {k: round(v) for k, v in figures.items()}
    print(f"a turn around a request: {figures['asgi']} ns under ASGI, {figures['wsgi']} ns under WSGI, {figures['json']} ns with a JSON body")
    print(f"an outbound request outside a turn: {figures['outside']} ns; inside one: {figures['inside']} ns")
    print(f"a model call with a 20 KB prompt: {figures['call']} ns; each streamed chunk: {figures['chunk']} ns")
    print(f"identify the person inside a turn: {figures['identify']} ns")
    over = [k for k, budget in BUDGET_NS.items() if figures[k] > budget]
    if over:
        print("over budget: " + ", ".join(f"{k} {figures[k]} ns > {BUDGET_NS[k]} ns" for k in over), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
