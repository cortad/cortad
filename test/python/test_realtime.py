"""Realtime model APIs over WebSocket, as test/realtime.test.mjs has them for Node, through every client a
Python app uses: websockets (sync, asyncio and legacy), websocket-client, aiohttp, and on websockets the
openai SDK (OpenAI and Azure) and google-genai. Each answer is a turn of the socket's conversation, with
the instructions, what was typed or said, the answer and the tokens; audio is never kept."""

import harness  # noqa: I001  first: it imports cortad.auto before any client

import asyncio
import json
import os
import ssl
import subprocess
import tempfile
import threading
import unittest
import warnings

import aiohttp
import openai
import websocket
import websockets.asyncio.client
import websockets.asyncio.server
import websockets.sync.client
from google import genai

from harness import turns_after

AUDIO = "QVVESU9CWVRFUw"
GEMINI = "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"


async def _answer(socket, path):
    """The stand-in model: OpenAI's events on any path, opening with the session the server made (Azure
    names the model only there), Gemini Live's on its own."""
    gemini = "BidiGenerateContent" in path
    answers = 0
    if not gemini:
        await socket.send(json.dumps({"type": "session.created", "session": {"model": "gpt-realtime"}}))
    async for raw in socket:
        e = json.loads(raw)
        if gemini and "setup" in e:
            await socket.send(json.dumps({"setupComplete": {}}))
        elif gemini and (e.get("clientContent") or e.get("client_content") or {}).get("turnComplete"):
            first, second = ("You are ", "welcome.") if answers else ("Your claim ", "is open.")
            answers += 1
            for message in ({"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm", "data": AUDIO}}]}}}, {"serverContent": {"modelTurn": {"parts": [{"text": first}]}}},
                            {"serverContent": {"modelTurn": {"parts": [{"text": second}]}}}, {"serverContent": {"turnComplete": True}}, {"usageMetadata": {"promptTokenCount": 7, "responseTokenCount": 4}}):
                await socket.send(json.dumps(message))
        elif not gemini and e.get("type") == "response.create":
            text = "You are welcome." if answers else "Your claim is open."
            answers += 1
            await socket.send(json.dumps({"type": "response.output_audio.delta", "delta": AUDIO}))
            await socket.send(json.dumps({"type": "response.output_text.delta", "delta": text}))
            await socket.send(json.dumps({"type": "response.done", "response": {"status": "completed", "output": [{"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": text}]}], "usage": {"input_tokens": 7, "output_tokens": 4}}}))


def _serve(tls=None):
    """The stand-in, on a loop of its own thread; its address once it listens."""
    ready = threading.Event()
    where = {}

    async def main():
        async with websockets.asyncio.server.serve(lambda s: _answer(s, s.request.path), "127.0.0.1", 0, ssl=tls) as server:
            where["url"] = f"{'wss' if tls else 'ws'}://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            ready.set()
            await asyncio.Future()

    threading.Thread(target=asyncio.run, args=(main(),), daemon=True).start()
    ready.wait(5)
    return where["url"]


def _certificate():
    """A throwaway certificate for 127.0.0.1: google-genai's live client connects over TLS only."""
    folder = tempfile.mkdtemp()
    cert, key = os.path.join(folder, "cert.pem"), os.path.join(folder, "key.pem")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], check=True, capture_output=True, timeout=60)
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(cert, key)
    return server, ssl.create_default_context(cafile=cert)


R = _serve()
OPENAI = f"{R}/v1/realtime?model=gpt-realtime"
SETUP = {"setup": {"model": "models/gemini-live", "systemInstruction": {"parts": [{"text": "You are the claims assistant."}]}}}


def _openai_events(said):
    return [json.dumps({"type": "conversation.item.create", "item": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": said}]}}), json.dumps({"type": "response.create"})]


SESSION = json.dumps({"type": "session.update", "session": {"instructions": "You are the claims assistant.", "tools": [{"type": "function", "name": "lookup_policy"}]}})
APPEND = json.dumps({"type": "input_audio_buffer.append", "audio": AUDIO})


def _gemini_turn(said):
    return json.dumps({"clientContent": {"turns": [{"role": "user", "parts": [{"text": said}]}], "turnComplete": True}})


def sync_session(send, recv, gemini):
    """A session over a socket a thread reads: two questions, each answered before the next."""
    if gemini:
        send(json.dumps(SETUP))
        recv()
    else:
        send(SESSION)
        send(APPEND)
    for said in ("Is my claim open?", "Thanks."):
        for event in ([_gemini_turn(said)] if gemini else _openai_events(said)):
            send(event)
        while True:
            message = recv()
            if ("usageMetadata" if gemini else "response.done") in (message if isinstance(message, str) else message.decode()):
                break


async def async_session(send, recv, gemini):
    if gemini:
        await send(json.dumps(SETUP))
        await recv()
    else:
        await send(SESSION)
        await send(APPEND)
    for said in ("Is my claim open?", "Thanks."):
        for event in ([_gemini_turn(said)] if gemini else _openai_events(said)):
            await send(event)
        while True:
            message = await recv()
            if ("usageMetadata" if gemini else "response.done") in (message if isinstance(message, str) else message.decode()):
                break


class Realtime(unittest.TestCase):
    def conversation(self, run, model):
        turns = turns_after(run, wait=0.1)
        self.assertEqual(len(turns), 2, "one turn per answer")
        self.assertEqual(turns[0]["conversation"], turns[1]["conversation"], "one conversation per socket")
        first, second = (t["calls"][0] for t in turns)
        self.assertEqual(first["model"], model)
        self.assertEqual(first["output"][0]["content"], "Your claim is open.")
        self.assertEqual([(m["role"], m["content"]) for m in second["messages"][-3:]], [("user", "Is my claim open?"), ("assistant", "Your claim is open."), ("user", "Thanks.")])
        self.assertEqual(second["output"][0]["content"], "You are welcome.")
        self.assertEqual(second["usage"]["output"], 4)
        self.assertNotIn(AUDIO, json.dumps(turns), "no audio is kept")

    def both(self, run):
        self.conversation(lambda: run(OPENAI, False), "gpt-realtime")
        self.conversation(lambda: run(f"{R}{GEMINI}?key=x", True), "models/gemini-live")

    def test_websockets_sync(self):
        def run(url, gemini):
            with websockets.sync.client.connect(url) as s:
                sync_session(s.send, s.recv, gemini)
        self.both(run)

    def test_websockets_asyncio(self):
        async def run(url, gemini):
            async with websockets.asyncio.client.connect(url) as s:
                await async_session(s.send, s.recv, gemini)
        self.both(lambda url, gemini: asyncio.run(run(url, gemini)))

    def test_websockets_legacy(self):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            import websockets.legacy.client

        async def run(url, gemini):
            async with websockets.legacy.client.connect(url) as s:
                await async_session(s.send, s.recv, gemini)

        self.both(lambda url, gemini: asyncio.run(run(url, gemini)))

    def test_websocket_client(self):
        def run(url, gemini):
            s = websocket.create_connection(url)
            try:
                sync_session(s.send, s.recv, gemini)
            finally:
                s.close()
        self.both(run)

    def test_aiohttp(self):
        async def run(url, gemini):
            async with aiohttp.ClientSession() as session, session.ws_connect(url) as s:
                await async_session(s.send_str, lambda: s.receive_str(), gemini)
        self.both(lambda url, gemini: asyncio.run(run(url, gemini)))

    def test_the_openai_sdks_realtime_client(self):
        client = openai.OpenAI(api_key="sk-test", websocket_base_url=f"{R}/v1")

        def run():
            with client.realtime.connect(model="gpt-realtime") as connection:
                connection.session.update(session={"type": "realtime", "instructions": "You are the claims assistant."})
                for said in ("Is my claim open?", "Thanks."):
                    connection.conversation.item.create(item={"type": "message", "role": "user", "content": [{"type": "input_text", "text": said}]})
                    connection.response.create()
                    for event in connection:
                        if event.type == "response.done":
                            break

        self.conversation(run, "gpt-realtime")

    def test_azure_realtime_through_the_openai_sdk(self):
        server, trusted = _certificate()
        client = openai.AzureOpenAI(api_key="az-test", api_version="2025-04-01-preview", azure_endpoint=_serve(server).replace("wss://", "https://"))

        def run():
            with client.realtime.connect(model="gpt-realtime", websocket_connection_options={"ssl": trusted}) as connection:
                connection.session.update(session={"type": "realtime", "instructions": "You are the claims assistant."})
                for said in ("Is my claim open?", "Thanks."):
                    connection.conversation.item.create(item={"type": "message", "role": "user", "content": [{"type": "input_text", "text": said}]})
                    connection.response.create()
                    for event in connection:
                        if event.type == "response.done":
                            break

        self.conversation(run, "gpt-realtime")

    def test_gemini_live_through_google_genai(self):
        server, trusted = _certificate()
        origin = _serve(server).replace("wss://", "https://")
        client = genai.Client(api_key="g-test", http_options={"base_url": origin, "api_version": "v1beta", "async_client_args": {"ssl": trusted}})

        async def run():
            async with client.aio.live.connect(model="gemini-live", config={"system_instruction": "You are the claims assistant."}) as session:
                await session.send_realtime_input(audio={"data": b"AUDIOBYTES", "mime_type": "audio/pcm"})
                for said in ("Is my claim open?", "Thanks."):
                    await session.send_client_content(turns={"role": "user", "parts": [{"text": said}]}, turn_complete=True)
                    await _usage(session)

        self.conversation(lambda: asyncio.run(run()), "models/gemini-live")


async def _usage(session):
    """Until the answer's token counts: google-genai ends receive() at turnComplete, and Gemini sends the
    counts in the message after it."""
    while True:
        async for message in session.receive():
            if message.usage_metadata:
                return


def tearDownModule():
    harness.stop()


if __name__ == "__main__":
    unittest.main()
