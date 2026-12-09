"""Chat over a WebSocket the app serves, under ASGI (FastAPI on uvicorn here): each message a person
sends is a turn, with the conversation its payload names, the person from a token in the upgrade's
query, and the words the app sent back on the socket, as test/inbound.test.mjs has it for Node."""

import harness  # noqa: I001  first: it imports cortad.auto before any server or framework

import json
import socket
import threading
import time
import unittest

import httpx
import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from websockets.sync.client import connect

from harness import CHAT, chat, digest, jwt, sent_turns, until

app = FastAPI()


@app.websocket("/chat")
async def chat_socket(ws: WebSocket):
    await ws.accept()
    async with httpx.AsyncClient() as client:
        try:
            while True:
                asked = json.loads(await ws.receive_text())
                answer = (await client.post(CHAT, json=chat("gpt-socket", asked["message"]))).json()["choices"][0]["message"]["content"]
                for word in answer.split(" "):
                    await ws.send_text(json.dumps({"type": "token", "text": word + " "}))
                await ws.send_text(json.dumps({"type": "done"}))
        except WebSocketDisconnect:
            pass


def serve():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True).start()
    port = sock.getsockname()[1]
    until(lambda: _accepts(port), 30)
    return port


def _accepts(port):
    try:
        socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
        return True
    except OSError:
        return False


class Sockets(unittest.TestCase):
    def test_fastapi_websocket_a_turn_per_message(self):
        port = serve()
        with connect(f"ws://127.0.0.1:{port}/chat?token={jwt({'sub': 'u_socket'})}") as ws:
            for message in ("Is my claim open?", "When will it be paid?"):
                ws.send(json.dumps({"conversationId": "conv-py-socket", "message": message}))
                while json.loads(ws.recv())["type"] != "done":
                    pass
            time.sleep(1.3)
        until(lambda: len([t for t in sent_turns() if t.get("conversation") == "conv-py-socket"]) >= 2, 10)
        turns = [t for t in sent_turns() if t.get("conversation") == "conv-py-socket"]
        self.assertEqual(len(turns), 2, "one turn per message")
        for t in turns:
            self.assertEqual(t["user"], digest("u_socket"))
            self.assertEqual(len(t["calls"]), 1)
            self.assertEqual(t["delivered"]["text"].strip(), harness.ANSWER)


if __name__ == "__main__":
    try:
        unittest.main(verbosity=1, exit=False)
    finally:
        harness.stop()
