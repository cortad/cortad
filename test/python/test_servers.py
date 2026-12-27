"""A turn per request whichever server answers it, with no framework or with any: uvicorn, Hypercorn,
Daphne, gunicorn, waitress, werkzeug and wsgiref calling a bare ASGI or WSGI app (served.py); Sanic,
Tornado and aiohttp.web answering from their own servers; Quart and Litestar at their own entry; and a
framework under a watched server (Flask under werkzeug) watched once. Servers that run as their own
process in production run as one here, sending their own turns."""

import harness  # noqa: I001  first: it imports cortad.auto before any server or framework

import asyncio
import http.client
import json
import os
import socket
import subprocess
import sys
import threading
import unittest
import urllib.parse
import wsgiref.simple_server

import served
from harness import ANSWER, ROOT, chat_id, digest, post, sent_turns, turns_after, until

ASKED = {"message": "Is my claim open?"}


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def accepting(port, most=30.0):
    def accepts():
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return True
        except OSError:
            return False
    until(accepts, most)
    return f"http://127.0.0.1:{port}"


def sent_twice(url):
    """The gateway's header on two lines, as a gateway that appends sends it."""
    parts = urllib.parse.urlsplit(url)
    body = json.dumps(ASKED).encode()
    conn = http.client.HTTPConnection(parts.netloc, timeout=10)
    try:
        conn.putrequest("POST", parts.path)
        for name, value in (("content-type", "application/json"), ("content-length", str(len(body))), ("x-forwarded-user", "client-user"), ("x-forwarded-user", "gateway-user")):
            conn.putheader(name, value)
        conn.endheaders(body)
        conn.getresponse().read()
    finally:
        conn.close()


def in_thread(main):
    threading.Thread(target=asyncio.run, args=(main,), daemon=True).start()


def in_process(*args):
    """A server in a process of its own, as it runs in production; it sends its own turns."""
    env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(ROOT / "python"), str(ROOT / "test/python")])}
    return subprocess.Popen([sys.executable, *args], env=env, cwd=ROOT / "test/python", stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def uvicorn_server(app):
    import uvicorn

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True).start()
    return accepting(sock.getsockname()[1])


def hypercorn_server(app, mode):
    from hypercorn.asyncio import serve
    from hypercorn.config import Config

    port = free_port()
    config = Config()
    config.bind = [f"127.0.0.1:{port}"]
    in_thread(serve(app, config, mode=mode, shutdown_trigger=lambda: asyncio.Future()))
    return accepting(port)


class QuietHandler(wsgiref.simple_server.WSGIRequestHandler):
    def log_message(self, *args):
        pass


def thread_server(server):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return accepting(server.server_port)


class Servers(unittest.TestCase):
    def answered(self, base, name, own_process=False):
        """One request to the app, and the one turn it made."""
        conversation = f"conv-{name}-01"
        url = f"{base}/chat/{conversation}"
        if own_process:
            post(url, ASKED, {"x-forwarded-user": f"u_{name}"})
            until(lambda: any(t.get("conversation") == chat_id(conversation) for t in sent_turns()), 10)
            turns = [t for t in sent_turns() if t.get("conversation") == chat_id(conversation)]
        else:
            turns = [t for t in turns_after(lambda: post(url, ASKED, {"x-forwarded-user": f"u_{name}"})) if t.get("conversation") == chat_id(conversation)]
        self.assertEqual(len(turns), 1, f"{name}: one turn for the request")
        turn = turns[0]
        self.assertEqual((turn["user"], turn["user_source"]), (digest(f"u_{name}"), "header"), f"{name}: the person, from the gateway's header")
        self.assertEqual((turn["input"], turn["output"], turn["status"], len(turn["calls"])), ("Is my claim open?", ANSWER, 200, 1), name)
        self.assertEqual((turn["delivered"]["type"][:16], turn["delivered"]["text"]), ("application/json", ANSWER), f"{name}: what the person received")
        return turn

    def names_no_one(self, base, name):
        """The gateway's header sent twice, as the server hands it to the app: no person."""
        conversation = f"conv-{name}-02"
        turns = [t for t in turns_after(lambda: sent_twice(f"{base}/chat/{conversation}")) if t.get("conversation") == chat_id(conversation)]
        self.assertEqual([(t.get("user"), t.get("user_source")) for t in turns], [(None, None)], f"{name}: the header sent twice names no one")

    def test_uvicorn_serves_any_asgi_app(self):
        base = uvicorn_server(served.asgi)
        self.answered(base, "uvicorn")
        self.names_no_one(base, "uvicorn")

    def test_hypercorn_serves_asgi_and_wsgi_apps(self):
        self.answered(hypercorn_server(served.asgi, "asgi"), "hypercorn-asgi")
        self.answered(hypercorn_server(served.wsgi, "wsgi"), "hypercorn-wsgi")

    def test_waitress_werkzeug_and_wsgiref_serve_any_wsgi_app(self):
        import waitress
        import werkzeug.serving

        server = waitress.create_server(served.wsgi, host="127.0.0.1", port=0)
        threading.Thread(target=server.run, daemon=True).start()
        self.answered(accepting(server.effective_port), "waitress")
        self.answered(thread_server(werkzeug.serving.make_server("127.0.0.1", 0, served.wsgi, threaded=True)), "werkzeug")
        base = thread_server(wsgiref.simple_server.make_server("127.0.0.1", 0, served.wsgi, handler_class=QuietHandler))
        self.answered(base, "wsgiref")
        self.names_no_one(base, "wsgiref")

    def test_gunicorn_workers_and_daphne_each_in_a_process_of_their_own(self):
        for name, args in (
            ("gunicorn-sync", ["-m", "gunicorn", "-k", "sync", "served:wsgi"]),
            ("gunicorn-gthread", ["-m", "gunicorn", "-k", "gthread", "--threads", "2", "served:wsgi"]),
            ("gunicorn-asgi", ["-m", "gunicorn", "-k", "gunicorn.workers.gasgi.ASGIWorker", "served:asgi"]),
            ("daphne", ["-m", "daphne", "served:asgi"]),
        ):
            port = free_port()
            bind = ["-b", f"127.0.0.1:{port}"] if args[1] == "gunicorn" else ["-b", "127.0.0.1", "-p", str(port)]
            server = in_process(*args[:2], *bind, *args[2:])
            try:
                self.answered(accepting(port), name, own_process=True)
            finally:
                server.terminate()
                server.wait(10)

    def test_sanic_from_its_own_server(self):
        port = free_port()
        server = in_process("-c", f"import served; served.sanic_app().run(host='127.0.0.1', port={port}, single_process=True, access_log=False)")
        try:
            self.answered(accepting(port), "sanic", own_process=True)
        finally:
            server.terminate()
            server.wait(10)

    def test_tornado_from_its_own_server(self):
        import tornado.httpserver
        import tornado.netutil
        import tornado.web

        class Chat(tornado.web.RequestHandler):
            async def post(self, conversation_id):
                self.write({"answer": await served.ask_async(json.loads(self.request.body)["message"])})

        sockets = tornado.netutil.bind_sockets(0, "127.0.0.1")

        async def main():
            tornado.httpserver.HTTPServer(tornado.web.Application([(r"/chat/([\w-]+)", Chat)])).add_sockets(sockets)
            await asyncio.Future()

        in_thread(main())
        base = accepting(sockets[0].getsockname()[1])
        turn = self.answered(base, "tornado")
        self.assertEqual(turn["conversation_source"], "request")
        self.names_no_one(base, "tornado")

    def test_aiohttp_web_from_its_own_server(self):
        from aiohttp import web

        async def chat(request):
            return web.json_response({"answer": await served.ask_async((await request.json())["message"])})

        where = {}

        async def main():
            app = web.Application()
            app.router.add_post("/chat/{conversation_id}", chat)
            runner = web.AppRunner(app)
            await runner.setup()
            site = web.TCPSite(runner, "127.0.0.1", 0)
            await site.start()
            where["port"] = site._server.sockets[0].getsockname()[1]
            await asyncio.Future()

        in_thread(main())
        until(lambda: "port" in where)
        base = accepting(where["port"])
        self.answered(base, "aiohttp")
        self.names_no_one(base, "aiohttp")

    def test_flask_under_werkzeug_is_watched_once_with_its_path_parameters(self):
        import werkzeug.serving
        from flask import Flask, request

        app = Flask("served")

        @app.post("/ask/<conversation_id>")
        def ask(conversation_id):
            return {"answer": served.ask(request.json["message"])}

        base = thread_server(werkzeug.serving.make_server("127.0.0.1", 0, app, threaded=True))
        turns = turns_after(lambda: post(f"{base}/ask/k-flask-1", ASKED))
        self.assertEqual(len(turns), 1, "the server and the framework watch the request once")
        self.assertEqual((turns[0]["conversation"], turns[0]["output"]), (chat_id("k-flask-1"), ANSWER), "the conversation from Flask's own path parameters")

    def test_quart_and_litestar_at_their_own_entry(self):
        from litestar import Litestar, post as route
        from quart import Quart, request

        quart = Quart("served")

        @quart.post("/chat/<conversation_id>")
        async def quart_chat(conversation_id):
            return {"answer": await served.ask_async((await request.get_json())["message"])}

        @route("/chat/{conversation_id:str}", status_code=200)
        async def litestar_chat(conversation_id: str, data: dict) -> dict:
            return {"answer": await served.ask_async(data["message"])}

        for name, app in (("quart", quart), ("litestar", Litestar([litestar_chat]))):
            conversation = f"conv-{name}-01"
            turns = turns_after(lambda: asyncio.run(_call(app, f"/chat/{conversation}", ASKED, f"u_{name}")))
            self.assertEqual([(t["conversation"], t["user"], t["output"]) for t in turns], [(chat_id(conversation), digest(f"u_{name}"), ANSWER)], name)


async def _call(app, path, body, user):
    """One request straight into an ASGI app, as a server it has no hook for would make it."""
    raw = json.dumps(body).encode()
    asked = [{"type": "http.request", "body": raw, "more_body": False}]
    sent = []
    done = asyncio.Event()

    async def receive():
        if asked:
            return asked.pop()
        await done.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)
        if message["type"] == "http.response.body" and not message.get("more_body"):
            done.set()

    headers = [(b"host", b"testserver"), (b"content-type", b"application/json"), (b"content-length", str(len(raw)).encode()), (b"x-forwarded-user", user.encode())]
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "", "headers": headers, "client": ("127.0.0.1", 1), "server": ("testserver", 80)}
    await app(scope, receive, send)
    return sent


def tearDownModule():
    harness.stop()


if __name__ == "__main__":
    unittest.main()
