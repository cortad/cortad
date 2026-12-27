"""The capture on the standard library alone, so it runs on every Python cortad supports, 3.9 and up (CI
runs it on 3.9): urllib and http.client calls, whole and streamed; a wsgiref server's turn with the ids
in its JSON body and what the person received; and work handed to a thread pool kept in the turn."""

import harness  # noqa: I001  first: it imports cortad.auto

import concurrent.futures
import http.client
import json
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
import wsgiref.simple_server

from harness import ANSWER, CHAT, M, chat, chat_id, deming, digest, post, turns_after


def ask(model, stream=False):
    req = urllib.request.Request(CHAT, data=json.dumps(chat(model, "Is my claim open?", stream=stream)).encode(), headers={"content-type": "application/json"})
    with urllib.request.urlopen(req) as res:
        return res.read()


def app(environ, start_response):
    json.loads(environ["wsgi.input"].read(int(environ.get("CONTENT_LENGTH") or 0)) or b"{}")
    if environ["PATH_INFO"] == "/pooled":
        concurrent.futures.ThreadPoolExecutor(1).submit(ask, "gpt-pooled").result()
    elif environ["PATH_INFO"] == "/notify":
        notice = urllib.request.Request(f"{M}/api/v10/channels/1234/messages", data=json.dumps({"content": "Your order shipped, Ana."}).encode(), headers={"content-type": "application/json"})
        try:
            urllib.request.urlopen(notice).read()
        except urllib.error.HTTPError:
            pass
    else:
        ask("gpt-test")
    start_response("200 OK", [("Content-Type", "text/event-stream")])
    return [f"data: {json.dumps({'content': ANSWER})}\n\n".encode()]


class Quiet(wsgiref.simple_server.WSGIRequestHandler):
    def log_message(self, *args):
        pass


SERVER = wsgiref.simple_server.make_server("127.0.0.1", 0, app, handler_class=Quiet)
threading.Thread(target=SERVER.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{SERVER.server_port}"


class Stdlib(unittest.TestCase):
    def test_urllib_and_http_client_whole_and_streamed(self):
        def run():
            ask("gpt-whole")
            ask("gpt-streamed", stream=True)
            url = urllib.parse.urlsplit(CHAT)
            conn = http.client.HTTPConnection(url.hostname, url.port)
            conn.request("POST", url.path, body=json.dumps(chat("gpt-conn", "Is my claim open?")), headers={"content-type": "application/json"})
            conn.getresponse().read()
            conn.close()

        (turn,) = turns_after(lambda: deming.run(run, conversation="stdlib"))
        self.assertEqual([(c["model"], ANSWER in json.dumps(c["output"]), c["usage"]["output"]) for c in turn["calls"]], [("gpt-test", True, 5)] * 3)

    def test_a_wsgiref_request_is_a_turn_with_the_ids_in_its_body(self):
        (turn,) = turns_after(lambda: post(f"{BASE}/chat", {"chatId": "chat-stdlib-1", "userId": "u_body"}, {"x-forwarded-user": "u_stdlib"}))
        self.assertEqual((turn["conversation"], turn["user"], turn["user_source"]), (chat_id("chat-stdlib-1"), digest("u_stdlib"), "header"))
        self.assertEqual((turn["output"], turn["status"], turn["delivered"]["text"]), (ANSWER, 200, ANSWER))

    def test_a_request_whose_only_call_on_a_models_path_is_not_a_model_call_sends_nothing(self):
        self.assertEqual(turns_after(lambda: post(f"{BASE}/notify", {})), [])

    def test_work_handed_to_a_thread_pool_stays_in_the_turn(self):
        (turn,) = turns_after(lambda: post(f"{BASE}/pooled", {}))
        self.assertEqual(len(turn["calls"]), 1)


def tearDownModule():
    SERVER.shutdown()
    harness.stop()


if __name__ == "__main__":
    unittest.main()
