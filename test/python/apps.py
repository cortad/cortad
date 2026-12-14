"""The app test_capture.py serves: FastAPI routes, a Flask app and a Django view, each calling the
stand-in model server (test/serve.mjs, at CORTAD_URL) through a different client, with no Cortad line
but the import below, first, as in an app's entry."""

import cortad.auto  # noqa: F401

import json
import os
import socket
import threading
import time

import aiohttp
import anthropic
import django
import httpx
import openai
import requests
import uvicorn
from django.conf import settings
from django.http import JsonResponse as DjangoJson
from django.urls import path as django_path
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from flask import Flask, Response, g, request as flask_request
from google import genai

from cortad import deming

M = os.environ["CORTAD_URL"]
CHAT = f"{M}/openai/v1/chat/completions"


def chat(model, content, **extra):
    return {"model": model, "messages": [{"role": "system", "content": "You are the claims assistant."}, {"role": "user", "content": content}], **extra}


api = FastAPI()


@api.post("/chat/{chat_id}")
async def chat_route(chat_id: str, request: Request):
    message = (await request.json())["message"]
    async with httpx.AsyncClient() as client:
        await client.post(CHAT, json={"model": "gpt-title", "messages": [{"role": "user", "content": "Name this chat."}]})
    requests.get(f"{M}/healthz")

    async def events():
        text = ""
        async with openai.AsyncOpenAI(api_key="sk-test", base_url=f"{M}/openai/v1", max_retries=0) as gpt:
            async for c in await gpt.chat.completions.create(**chat("gpt-test", message), stream=True):
                t = c.choices[0].delta.content if c.choices else None
                if t:
                    text += t
                    yield f"data: {json.dumps({'type': 'chunk', 'content': t})}\n\n"
        yield f"data: {json.dumps({'type': 'done', 'message': text})}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


@api.post("/every")
def every():
    httpx.post(CHAT, json=chat("gpt-httpx", "q"), headers={"x-fake-gzip": "1"}).json()
    with httpx.stream("POST", CHAT, json=chat("gpt-httpx-raw", "q"), headers={"x-fake-gzip": "1"}) as r:
        r.read()
    with httpx.stream("POST", CHAT, json=chat("gpt-httpx-sse", "q", stream=True)) as r:
        list(r.iter_lines())
    requests.post(CHAT, json=chat("gpt-requests", "q"), headers={"x-fake-gzip": "1"}).json()
    with requests.post(CHAT, json=chat("gpt-requests-sse", "q", stream=True), stream=True) as r:
        list(r.iter_lines())
    gpt = openai.OpenAI(api_key="sk-test", base_url=f"{M}/openai/v1", max_retries=0)
    gpt.chat.completions.create(**chat("gpt-openai", "q"))
    list(gpt.chat.completions.create(**chat("gpt-openai-sse", "q"), stream=True))
    claude = anthropic.Anthropic(api_key="sk-ant-test", base_url=f"{M}/anthropic", max_retries=0)
    claude.messages.create(model="claude-test", max_tokens=50, messages=[{"role": "user", "content": "q"}])
    list(claude.messages.create(model="claude-test", max_tokens=50, messages=[{"role": "user", "content": "q"}], stream=True))
    google = genai.Client(api_key="g-test", http_options={"base_url": f"{M}/google"})
    google.models.generate_content(model="gemini-test", contents="q")
    list(google.models.generate_content_stream(model="gemini-test", contents="q"))
    return {"ok": True}


@api.post("/every-async")
async def every_async():
    async with aiohttp.ClientSession() as session:
        async with session.post(CHAT, json=chat("gpt-aiohttp", "q"), headers={"x-fake-gzip": "1"}) as r:
            await r.json()
        async with session.post(CHAT, json=chat("gpt-aiohttp-sse", "q", stream=True)) as r:
            async for _ in r.content:
                pass
    async with anthropic.AsyncAnthropic(api_key="sk-ant-test", base_url=f"{M}/anthropic", max_retries=0) as claude:
        async with claude.messages.stream(model="claude-test", max_tokens=50, messages=[{"role": "user", "content": "q"}]) as s:
            await s.get_final_message()
    async with genai.Client(api_key="g-test", http_options={"base_url": f"{M}/google"}).aio as google:
        await google.models.generate_content(model="gemini-test", contents="q")
        async for _ in await google.models.generate_content_stream(model="gemini-test", contents="q"):
            pass
    return {"ok": True}


@api.post("/ask")
def ask(body: dict):
    answer = httpx.post(CHAT, json={"model": "gpt-test", "messages": body["history"]}).json()
    return {"answer": answer["choices"][0]["message"]["content"]}


@api.post("/named")
def named():
    deming.context(user="u_9", conversation="k-1")
    httpx.post(CHAT, json=chat("gpt-test", "q"))
    return {"ok": True}


@api.post("/identified")
def identified():
    deming.identify("member-42")
    httpx.post(CHAT, json=chat("gpt-test", "q"))
    return {"ok": True}


@api.post("/traits")
def traits():
    deming.identify("member-43", {"name": "Ana Diaz", "email": "ana@example.com", "grade": "7", "phone": "+1 415 555 0100"})
    deming.context(properties={"phone": "+1 415 555 0199", "ticket": "reach me at bo@example.com"})
    httpx.post(CHAT, json=chat("gpt-test", "I am Ana, ana@example.com"))
    return {"ok": True}


@api.post("/retry")
def retry():
    try:
        openai.OpenAI(api_key="sk-test", base_url=f"{M}/openai/v1", max_retries=1).chat.completions.create(**chat("boom", "q"))
    except openai.InternalServerError:
        pass
    return JSONResponse({"error": "the model failed"}, status_code=502)


web = Flask(__name__)


@web.post("/threads/<thread>/reply")
def reply(thread):
    answer = requests.post(CHAT, json=chat("gpt-test", flask_request.json["message"])).json()
    return {"answer": answer["choices"][0]["message"]["content"]}


@web.post("/mine")
def mine():
    # Flask-Login keeps the user it loaded for this request on g; this app's session holds member 7.
    g._login_user = Member(7)
    return reply("t-mine-0001")


@web.post("/stream")
def streamed():
    def words():
        answer = requests.post(CHAT, json=chat("gpt-test", "q")).json()
        yield answer["choices"][0]["message"]["content"]
    return Response(words(), mimetype="text/plain")


def django_ask(request, conversation_id):
    answer = httpx.post(CHAT, json=chat("gpt-test", "q")).json()
    return DjangoJson({"answer": answer["choices"][0]["message"]["content"]})


def django_mine(request, conversation_id):
    """A view behind sign-in, as login_required guards one: it reads request.user."""
    if not request.user.is_authenticated:
        return DjangoJson({"error": "sign in"}, status=403)
    return django_ask(request, conversation_id)


class Member:
    """A signed-in user as an app's own model has them."""

    is_authenticated = True

    def __init__(self, pk):
        self.pk = self.id = pk


class SignedIn:
    """Django's AuthenticationMiddleware, as it lays the session's user on each request: lazily, cached
    on the request once read. This app's session always holds member 42."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        from django.utils.functional import SimpleLazyObject

        def load():
            request._cached_user = Member(42)
            return request._cached_user
        request.user = SimpleLazyObject(load)
        return self.get_response(request)


urlpatterns = [django_path("conversations/<str:conversation_id>/ask", django_ask), django_path("conversations/<str:conversation_id>/mine", django_mine)]
settings.configure(ROOT_URLCONF=__name__, ALLOWED_HOSTS=["*"], SECRET_KEY="test", MIDDLEWARE=[f"{__name__}.SignedIn"])
django.setup()


def serve(app):
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="off"))
    threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True).start()
    while not server.started:
        time.sleep(0.01)
    return server, f"http://127.0.0.1:{sock.getsockname()[1]}"
