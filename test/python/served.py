"""Apps with no framework at all, a bare ASGI callable and a bare WSGI one, for the servers that call
them; each reads the request's JSON, asks the stand-in model (at CORTAD_URL), and answers with JSON.
When a server starts one in a process of its own, its first line is what turns Deming on, as in an app.

Paths: /noread answers without reading the body; /pooled asks from a thread pool, both ways; /later
answers 202 first and asks the model after."""

import cortad.auto  # noqa: F401

import asyncio
import concurrent.futures
import json
import os

import httpx
import requests

CHAT = f"{os.environ['CORTAD_URL']}/openai/v1/chat/completions"


def _chat(content):
    return {"model": "gpt-test", "messages": [{"role": "system", "content": "You are the claims assistant."}, {"role": "user", "content": content}]}


def ask(content):
    return requests.post(CHAT, json=_chat(content)).json()["choices"][0]["message"]["content"]


async def ask_async(content):
    async with httpx.AsyncClient() as client:
        return (await client.post(CHAT, json=_chat(content))).json()["choices"][0]["message"]["content"]


async def asgi(scope, receive, send):
    if scope["type"] == "lifespan":
        while True:
            message = await receive()
            await send({"type": f"{message['type']}.complete"})
            if message["type"] == "lifespan.shutdown":
                return
    if scope["type"] != "http":
        return
    path, body = scope["path"], b""
    while path != "/noread":
        message = await receive()
        body += message.get("body", b"")
        if not message.get("more_body"):
            break
    asked = json.loads(body or b"{}").get("message", "Is my claim open?")
    if path == "/later":
        await _respond(send, 202, {"queued": True})
        await asyncio.sleep(0.02)
        await ask_async("Summarise the claim.")
        return
    if path == "/pooled":
        await asyncio.get_running_loop().run_in_executor(None, ask, asked)
        answer = concurrent.futures.ThreadPoolExecutor(1).submit(ask, asked).result()
    else:
        answer = await ask_async(asked)
    await _respond(send, 200, {"answer": answer})


async def _respond(send, status, body):
    await send({"type": "http.response.start", "status": status, "headers": [(b"content-type", b"application/json")]})
    await send({"type": "http.response.body", "body": json.dumps(body).encode()})


def wsgi(environ, start_response):
    length = int(environ.get("CONTENT_LENGTH") or 0)
    body = environ["wsgi.input"].read(length) if length else b""
    answer = ask(json.loads(body or b"{}").get("message", "Is my claim open?"))
    start_response("200 OK", [("content-type", "application/json")])
    return [json.dumps({"answer": answer}).encode()]


def sanic_app():
    from sanic import Sanic
    from sanic.response import json as answered

    app = Sanic("served")

    @app.post("/chat/<conversation_id>")
    async def chat(request, conversation_id):
        return answered({"answer": await ask_async(request.json["message"])})

    return app
