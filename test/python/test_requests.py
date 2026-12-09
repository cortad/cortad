"""What a request shows about who asked and in which conversation, as test/frameworks.test.mjs has it for
Node: ids in the JSON body, kept as the app reads it and never read ahead of it; signed-in session
cookies; work handed to a thread pool staying in the request's turn; a turn that waits for a model
called after the answer went out, and goes out after its wait for one that never ends; and fifty
requests at once, each turn holding its own call."""

import harness  # noqa: I001  first: it imports cortad.auto before any server

import concurrent.futures
import json
import time
import unittest
import wsgiref.simple_server

import served
from harness import ANSWER, chat, digest, jwt, post, turns_after
from test_servers import QuietHandler, thread_server, uvicorn_server

ASGI = uvicorn_server(served.asgi)
WSGI = thread_server(wsgiref.simple_server.make_server("127.0.0.1", 0, served.wsgi, handler_class=QuietHandler))


def one(path, body, headers=None, base=ASGI):
    (turn,) = turns_after(lambda: post(f"{base}{path}", body, headers))
    return turn


class Requests(unittest.TestCase):
    def test_ids_in_the_json_body_as_the_app_read_it(self):
        turn = one("/chat", {"chatId": "chat-body-1", "userId": "u_body", "message": "Is my claim open?"})
        self.assertEqual((turn["conversation"], turn["conversation_source"]), ("chat-body-1", "request"))
        self.assertEqual((turn["user"], turn["user_source"]), (digest("u_body"), "body"))
        vercel = one("/chat", {"id": "chat-vercel-1", "messages": [{"role": "user", "content": "Is my claim open?"}]}, base=WSGI)
        self.assertEqual(vercel["conversation"], "chat-vercel-1", "the Vercel AI SDK's chat id beside its messages, read through wsgi.input")

    def test_a_body_the_app_never_read_is_never_read(self):
        turn = one("/noread", {"chatId": "chat-unread-1", "userId": "u_unread"})
        self.assertEqual((turn["conversation_source"], turn.get("user")), ("inferred", None))

    def test_a_signed_in_session_cookie_names_the_person(self):
        clerk = one("/chat", {"message": "Is my claim open?"}, {"cookie": f"theme=dark; __session={jwt({'sub': 'user_clerk'})}"})
        self.assertEqual((clerk["user"], clerk["user_source"]), (digest("user_clerk"), "token"))
        opaque = one("/chat", {"message": "Is my claim open?"}, {"cookie": "authjs.session-token=opaque-session-value-123"})
        self.assertEqual((opaque["user"], opaque["user_source"]), (digest("authjs.session-token:opaque-session-value-123"), "session"))

    def test_work_handed_to_a_thread_pool_stays_in_the_turn(self):
        turn = one("/pooled", {"message": "Is my claim open?"})
        self.assertEqual(len(turn["calls"]), 2, "run_in_executor and ThreadPoolExecutor.submit both joined the request's turn")

    def test_a_model_called_after_the_answer_went_out_waits_in_the_turn(self):
        (turn,) = turns_after(lambda: post(f"{ASGI}/later", {}), wait=0.3)
        self.assertEqual((turn["status"], len(turn["calls"]), turn["input"]), (202, 1, "Summarise the claim."))

    def test_a_turn_whose_call_never_ends_still_goes_out_when_its_wait_is_over(self):
        from cortad import scope
        from cortad.capture.net import begin, sent
        from cortad.state import context

        waited, scope._MOST_WAIT_S = scope._MOST_WAIT_S, 0.1
        try:
            turn = scope.Scope({"conversation": "never-ends"})
            token = context.set(turn)
            sent(begin("POST", "https://api.example.com", "/v1/chat/completions"), json.dumps(chat("gpt-test", "Is my claim open?")))
            context.reset(token)
            turn.close({})
            turns = [t for t in turns_after(lambda: time.sleep(0.3)) if t["conversation"] == "never-ends"]
        finally:
            scope._MOST_WAIT_S = waited
        self.assertEqual([(len(t["calls"]), t["calls"][0]["end"]) for t in turns], [(1, None)], "sent with the call still open, as Node's timer sends it")

    def test_fifty_requests_at_once_each_turn_holds_its_own_call(self):
        ids = [f"conc-{i}" for i in range(50)]
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            turns = turns_after(lambda: list(pool.map(lambda i: post(f"{ASGI}/chat", {"message": f"question for {i}"}), ids)), wait=0.3)
        self.assertEqual(len(turns), 50)
        self.assertTrue(all(len(t["calls"]) == 1 and t["output"] == ANSWER for t in turns))
        self.assertEqual(sorted(t["input"] for t in turns), sorted(f"question for {i}" for i in ids), "every request's turn holds its own question")


def tearDownModule():
    harness.stop()


if __name__ == "__main__":
    unittest.main()
