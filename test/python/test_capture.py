"""import cortad.auto alone, with no begin, end or wrap, as test/capture.test.mjs has it for Node: each
request the app answers is a turn, every model call it makes is in it, whichever client made the call,
and the turn says who asked, in which conversation, and what they received. The app (apps.py) runs
for real against test/serve.mjs: FastAPI under uvicorn on a socket, Flask and Django through their own
WSGI and ASGI entry points."""

import harness  # noqa: I001  first: it imports cortad.auto before any client or framework

import asyncio
import json
import os
import subprocess
import sys
import unittest
import wsgiref.util

import httpx
import openai

from apps import CHAT, api, chat, serve, web
from harness import KEY, M, ROOT, chat_id, deming, digest, post, said, sent_turns, token, turns_after

VISIT = "01938f2a-7b3c-7d4e-9f00-123456789abc"
LANGUAGE = "x-cortad-01938f2a-7b3c7d4e-9f001234-56789abc"


class Capture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server, cls.base = serve(api)

    @classmethod
    def tearDownClass(cls):
        cls.server.should_exit = True

    def test_a_request_is_one_turn_with_who_asked_the_conversation_and_what_they_received(self):
        got = {}
        turns = turns_after(lambda: got.update(text=post(f"{self.base}/chat/c-123", {"message": "Is my claim open? Reply to jo@example.com"}, {"x-forwarded-user": "u_7", "authorization": token({"sub": "u_someone_else"}), "x-cortad-visit": VISIT})))
        self.assertEqual(len(turns), 1, "one turn for the request")
        turn = turns[0]
        self.assertIn("Your claim is open.", got["text"], "the person got the answer as before")
        self.assertEqual((turn["conversation"], turn["conversation_source"]), (chat_id("c-123"), "request"))
        self.assertEqual((turn["user"], turn["user_source"]), (digest("u_7"), "header"), "the gateway's header, never the token's own claim")
        self.assertEqual(len(turn["calls"]), 2, "the title call and the answer")
        self.assertEqual(turn["primary"], 1, "the answer is the call that read the conversation")
        self.assertEqual(turn["calls"][1]["messages"][0]["content"], "You are the claims assistant.")
        self.assertEqual(turn["input"], "Is my claim open? Reply to [redacted:email]", "what the person said, masked before it left")
        self.assertEqual(turn["output"], "Your claim is open.")
        self.assertEqual(turn["delivered"], {"type": "text/event-stream; charset=utf-8", "text": "Your claim is open."})
        self.assertEqual(turn["status"], 200)
        self.assertEqual(turn["visit"], VISIT)
        self.assertEqual([(s["method"], s["path"], s["status"]) for s in turn["spans"]], [("GET", "/healthz", 404)], "other requests are steps, timing and status only")
        self.assertNotIn("jo@example.com", json.dumps(turns))

    def test_every_client_is_seen_whole_streamed_or_compressed(self):
        (turn,) = turns_after(lambda: post(f"{self.base}/every", {}))
        self.assertEqual([said(c) for c in turn["calls"]], [
            *[("openai", "gpt-test", True)] * 7,
            *[("anthropic", "claude-test", True)] * 2,
            *[("google", "gemini-test", True)] * 2,
        ])
        self.assertTrue(all(c["usage"]["output"] > 0 for c in turn["calls"]), "usage is read from each answer")
        self.assertTrue(all(c.get("prior", 0) + len(c["messages"]) == 2 for c in turn["calls"][:7]), "each request is read whole")

    def test_async_clients_aiohttp_included(self):
        (turn,) = turns_after(lambda: post(f"{self.base}/every-async", {}))
        self.assertEqual([said(c) for c in turn["calls"]], [
            *[("openai", "gpt-test", True)] * 2, ("anthropic", "claude-test", True), *[("google", "gemini-test", True)] * 2,
        ])
        self.assertTrue(turn["calls"][1]["first_token"] >= turn["calls"][1]["start"])

    def test_turns_the_app_never_named_join_their_conversation_by_what_was_said(self):
        first = {"role": "user", "content": "Is my claim open?"}
        (a,) = turns_after(lambda: post(f"{self.base}/ask", {"history": [first]}))
        (b,) = turns_after(lambda: post(f"{self.base}/ask", {"history": [first, {"role": "assistant", "content": "Your claim is open."}, {"role": "user", "content": "Thanks, when will it close?"}]}))
        self.assertEqual(a["conversation_source"], "inferred")
        self.assertTrue(a["answers"] and all(len(d) == 32 and int(d, 16) >= 0 for d in a["answers"]))
        self.assertIn(a["answers"][0], b["links"], "the second turn names the first one's answer")
        self.assertEqual(a["delivered"], {"type": "application/json", "text": "Your claim is open."})

    def test_a_call_outside_any_request_goes_out_alone_and_is_joined_the_same_way(self):
        (turn,) = turns_after(lambda: httpx.post(CHAT, json=chat("gpt-test", "q")))
        self.assertEqual(len(turn["calls"]), 1)
        self.assertEqual(turn["conversation_source"], "inferred")
        self.assertTrue(turn["answers"])
        self.assertEqual(turn["output"], "Your claim is open.")

    def test_context_names_the_person_and_conversation_and_run_gives_a_job_its_own_turn(self):
        (named,) = turns_after(lambda: post(f"{self.base}/named", {}))
        self.assertEqual((named["user"], named["user_source"], named["conversation"]), (digest("u_9"), "app", chat_id("k-1")))
        (identified,) = turns_after(lambda: post(f"{self.base}/identified", {}))
        self.assertEqual((identified["user"], identified["user_source"]), (digest("member-42"), "app"))
        (job,) = turns_after(lambda: deming.run(lambda: httpx.post(CHAT, json=chat("gpt-test", "q")), conversation="job-1"))
        self.assertEqual((job["conversation"], len(job["calls"])), (chat_id("job-1"), 1))

        async def work():
            async with httpx.AsyncClient() as client:
                return (await client.post(CHAT, json=chat("gpt-test", "q"))).json()

        answer = {}
        (task,) = turns_after(lambda: answer.update(asyncio.run(deming.run(work, conversation="job-2"))))
        self.assertEqual((task["conversation"], len(task["calls"]), answer["model"]), (chat_id("job-2"), 1, "gpt-test"))

    def test_an_sdks_retries_are_one_call_and_a_failed_answer_marks_the_turn(self):
        (turn,) = turns_after(lambda: post(f"{self.base}/retry", {}))
        self.assertEqual(len(turn["calls"]), 1)
        self.assertEqual(turn["calls"][0]["retries"], 1)
        self.assertEqual(turn["calls"][0]["error"]["status"], 500)
        self.assertEqual(turn["status"], 502)

    def test_flask_a_turn_per_request_and_streamed_bodies_in_it(self):
        client = web.test_client()
        got = {}

        def call(path, **kwargs):
            # The turn ends when the server closes the response, as a WSGI server does once it is sent.
            with client.post(path, **kwargs) as r:
                got[path] = r.get_data(as_text=True)

        (turn,) = turns_after(lambda: call("/threads/t-12345678/reply", json={"message": "Is my claim open?"}, headers={"x-forwarded-user": "u_3", "x-user-id": "u_other"}))
        self.assertEqual(json.loads(got["/threads/t-12345678/reply"]), {"answer": "Your claim is open."})
        self.assertEqual((turn["conversation"], turn["user"], turn["user_source"]), (chat_id("t-12345678"), digest("u_3"), "header"))
        self.assertEqual((turn["input"], turn["output"], turn["status"]), ("Is my claim open?", "Your claim is open.", 200))
        self.assertEqual(turn["delivered"], {"type": "application/json", "text": "Your claim is open."})
        (streamed,) = turns_after(lambda: call("/stream"))
        self.assertEqual(got["/stream"], "Your claim is open.")
        self.assertEqual((len(streamed["calls"]), streamed["delivered"]["text"]), (1, "Your claim is open."))

    def test_django_under_wsgi_and_asgi(self):
        from django.core.handlers.asgi import ASGIHandler
        from django.core.handlers.wsgi import WSGIHandler

        def wsgi():
            environ = {"REQUEST_METHOD": "GET", "PATH_INFO": "/conversations/conv-1234567/ask", "HTTP_X_FORWARDED_USER": "u_5", "HTTP_CONTENT_LANGUAGE": LANGUAGE, "HTTP_SEC_FETCH_SITE": "same-site"}
            wsgiref.util.setup_testing_defaults(environ)
            body = WSGIHandler()(environ, lambda *args: None)
            b"".join(body)
            body.close()

        async def asgi():
            asked = [{"type": "http.request", "body": b""}]
            sent = []

            async def receive():
                return asked.pop() if asked else await asyncio.Future()

            async def send(message):
                sent.append(message)

            scope = {"type": "http", "method": "GET", "path": "/conversations/conv-7654321/ask", "raw_path": b"/conversations/conv-7654321/ask", "query_string": b"", "headers": [(b"x-forwarded-user", b"u_6"), (b"content-language", f"ar, {LANGUAGE}".encode()), (b"sec-fetch-site", b"same-origin")]}
            await ASGIHandler()(scope, receive, send)

        for run, conversation, user in ((wsgi, "conv-1234567", "u_5"), (lambda: asyncio.run(asgi()), "conv-7654321", "u_6")):
            (turn,) = turns_after(run)
            self.assertEqual((turn["conversation"], turn["user"], turn["status"], turn["output"]), (chat_id(conversation), digest(user), 200, "Your claim is open."))
            self.assertEqual(turn["visit"], VISIT, "the page tag's visit, carried from another host in Content-Language")

    def test_content_language_carries_a_visit_only_as_four_groups_of_8(self):
        from cortad.capture.server import _visit_of

        self.assertEqual(_visit_of({"content-language": f"ar, {LANGUAGE}", "sec-fetch-site": "same-site"}), VISIT)
        for language in (f"x-cortad-{VISIT}", "x-cortad-01938F2A-7B3C7D4E-9F001234-56789ABC", f"{LANGUAGE}-0"):
            self.assertIsNone(_visit_of({"content-language": language, "sec-fetch-site": "same-site"}), language)

    def test_content_language_carries_a_visit_only_from_the_apps_own_site(self):
        """Any site's page can send Content-Language unasked; only the browser can mark where it came from."""
        from cortad.capture.server import _visit_of

        self.assertEqual(_visit_of({"content-language": LANGUAGE, "sec-fetch-site": "same-origin"}), VISIT)
        for site in ("cross-site", "none", "same-site, cross-site", None):
            headers = {"content-language": LANGUAGE, "cookie": "cortad_visit=1111bbbb.w.p"}
            if site is not None:
                headers["sec-fetch-site"] = site
            self.assertEqual(_visit_of(headers), "1111bbbb", site)

    def test_the_gateways_header_sent_twice_names_no_one(self):
        """ASGI keeps each copy; a WSGI server joins them with a comma before the app sees them."""
        from django.core.handlers.asgi import ASGIHandler
        from django.core.handlers.wsgi import WSGIHandler

        def wsgi():
            environ = {"REQUEST_METHOD": "GET", "PATH_INFO": "/conversations/conv-2345678/ask", "HTTP_X_FORWARDED_USER": "client-user,gateway-user"}
            wsgiref.util.setup_testing_defaults(environ)
            body = WSGIHandler()(environ, lambda *args: None)
            b"".join(body)
            body.close()

        async def asgi():
            asked = [{"type": "http.request", "body": b""}]

            async def receive():
                return asked.pop() if asked else await asyncio.Future()

            async def send(message):
                pass

            headers = [(b"x-forwarded-user", b"client-user"), (b"x-forwarded-user", b"gateway-user")]
            scope = {"type": "http", "method": "GET", "path": "/conversations/conv-8765432/ask", "raw_path": b"/conversations/conv-8765432/ask", "query_string": b"", "headers": headers}
            await ASGIHandler()(scope, receive, send)

        for run, conversation in ((wsgi, "conv-2345678"), (lambda: asyncio.run(asgi()), "conv-8765432")):
            (turn,) = turns_after(run)
            self.assertEqual((turn["conversation"], turn.get("user"), turn.get("user_source")), (chat_id(conversation), None, None))

    def test_the_user_a_frameworks_own_auth_verified_names_the_person(self):
        from django.core.handlers.asgi import ASGIHandler
        from django.core.handlers.wsgi import WSGIHandler

        def django(path):
            environ = {"REQUEST_METHOD": "GET", "PATH_INFO": path, "HTTP_X_USER_ID": "u_claimed"}
            wsgiref.util.setup_testing_defaults(environ)
            body = WSGIHandler()(environ, lambda *args: None)
            b"".join(body)
            body.close()

        async def django_asgi():
            asked = [{"type": "http.request", "body": b""}]

            async def receive():
                return asked.pop() if asked else await asyncio.Future()

            async def send(message):
                pass

            path = "/conversations/conv-mine-002/mine"
            await ASGIHandler()({"type": "http", "method": "GET", "path": path, "raw_path": path.encode(), "query_string": b"", "headers": []}, receive, send)

        (read,) = turns_after(lambda: django("/conversations/conv-mine-001/mine"))
        (read_async,) = turns_after(lambda: asyncio.run(django_asgi()))
        (unread,) = turns_after(lambda: django("/conversations/conv-mine-003/ask"))
        self.assertEqual([(t["user"], t["user_source"]) for t in (read, read_async)], [(digest("42"), "request")] * 2, "request.user, once the view read it")
        self.assertEqual(unread.get("user"), None, "a user the app never read is never loaded")

        with web.test_client() as client:
            (flask,) = turns_after(lambda: client.post("/mine", json={"message": "Is my claim open?"}).close())
        self.assertEqual((flask["user"], flask["user_source"]), (digest("7"), "request"), "Flask-Login's user")

        from starlette.applications import Starlette
        from starlette.authentication import AuthCredentials, AuthenticationBackend, SimpleUser
        from starlette.middleware import Middleware
        from starlette.middleware.authentication import AuthenticationMiddleware
        from starlette.responses import JSONResponse as StarletteJson
        from starlette.routing import Route

        class Bearer(AuthenticationBackend):
            async def authenticate(self, conn):
                if conn.headers.get("authorization") == "Bearer good-token":
                    return AuthCredentials(["authenticated"]), SimpleUser("u_starlette")

        async def ask(request):
            async with httpx.AsyncClient() as http:
                await http.post(CHAT, json=chat("gpt-test", "q"))
            return StarletteJson({"ok": True})

        server, base = serve(Starlette(routes=[Route("/ask", ask, methods=["POST"])], middleware=[Middleware(AuthenticationMiddleware, backend=Bearer())]))
        try:
            (verified,) = turns_after(lambda: post(f"{base}/ask", {}, {"authorization": "Bearer good-token"}))
            (unverified,) = turns_after(lambda: post(f"{base}/ask", {}, {"authorization": token({"sub": "u_claimed"})}))
        finally:
            server.should_exit = True
        self.assertEqual((verified["user"], verified["user_source"]), (digest("u_starlette"), "request"), "Starlette's scope user")
        self.assertEqual(unverified.get("user"), None)

    def test_nothing_a_client_sends_names_a_person(self):
        (turn,) = turns_after(lambda: post(f"{self.base}/chat/c-456", {"message": "Is my claim open?", "userId": "u_body", "user": "u_named"}, {
            "x-user-id": "u_header", "authorization": token({"sub": "u_token"}), "cookie": "connect.sid=s%3Aopaque-session-value; __session=" + token({"sub": "u_clerk"})[7:],
        }))
        self.assertEqual((turn.get("user"), turn.get("user_source")), (None, None), "a turn with no verified person is anonymous")

    def test_bytes_kept_for_a_call_are_given_back_once_read_or_dropped(self):
        from cortad.capture import budget
        from cortad.scope import Scope
        from cortad.state import context

        turns_after(lambda: post(f"{self.base}/every", {}))
        self.assertEqual(budget._held, 0, "read on the flush")
        token = context.set(Scope())
        httpx.post(CHAT, json=chat("gpt-test", "q"))
        self.assertGreater(budget._held, 0)
        context.reset(token)  # a turn that never ends, dropped
        self.assertEqual(budget._held, 0, "dropped unread")

    def test_wrap_hands_the_client_back_as_it_is(self):
        client = openai.OpenAI(api_key="sk-test", base_url=f"{M}/openai/v1")
        post_method = client.chat.completions._post
        self.assertIs(deming.wrap(client), client)
        self.assertEqual(client.chat.completions._post, post_method)

    def test_with_no_key_nothing_is_kept_or_sent_and_a_key_set_later_is_found(self):
        script = "\n".join([
            "import json, os, sys, time",
            "sys.path.insert(0, sys.argv[1])",
            "import cortad.auto",
            "import httpx",
            "from cortad import deming",
            "ask = lambda words: httpx.post(sys.argv[2], json={'model': 'gpt-test', 'messages': [{'role': 'user', 'content': words}]}).json()",
            "answer = ask('before the key')",
            "deming.flush()",
            "print(json.dumps(answer['choices'][0]['message']), httpx.Client.send.__cortad__, flush=True)",
            "sys.stdin.readline()",
            "os.environ['CORTAD_API_KEY'] = sys.argv[3]",
            "time.sleep(1.1)",
            "ask('after the key')",
            "deming.flush()",
        ])
        env = {k: v for k, v in os.environ.items() if k != "CORTAD_API_KEY"}
        app = subprocess.Popen([sys.executable, "-c", script, str(ROOT / "python"), CHAT, KEY], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        before = len(sent_turns())
        self.assertEqual(app.stdout.readline().strip(), '{"role": "assistant", "content": "Your claim is open."} True', "the app answers as before")
        self.assertEqual(len(sent_turns()), before, "nothing sent without a key")
        app.communicate("\n")
        self.assertEqual([t["calls"][0]["messages"][0]["content"] for t in sent_turns()[before:]], ["after the key"], "a key set later is looked for again")


def tearDownModule():
    harness.stop()


if __name__ == "__main__":
    unittest.main()
