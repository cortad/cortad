"""Every HTTP client an app reaches a model through, seen with nothing but `import cortad.auto`: urllib,
urllib3, requests, botocore and http.client itself, each call once (requests sits on urllib3), whole,
streamed, chunked or compressed; Bedrock through boto3, its binary event streams included; and every
provider protocol the capture reads, through each client, as test/protocols.test.mjs has it for Node."""

import harness  # noqa: I001  first: it imports cortad.auto before any client

import http.client
import json
import unittest
import urllib.parse
import urllib.request

import boto3
import cohere
import httpx
import requests
import urllib3

from cortad.capture.match import api_of
from harness import ANSWER, CHAT, M, chat, chat_id, deming, turns_after

USER = [{"role": "user", "content": "Is my claim open?"}]


def one_turn(test, run, conversation):
    turns = [t for t in turns_after(lambda: deming.run(run, conversation=conversation)) if t["conversation"] == chat_id(conversation)]
    test.assertEqual(len(turns), 1, "one turn")
    return turns[0]


def answered(c):
    return ANSWER in json.dumps(c["output"])


class Clients(unittest.TestCase):
    def test_urllib_urllib3_requests_and_http_client_each_seen_once(self):
        pool = urllib3.PoolManager()

        def run():
            urllib.request.urlopen(urllib.request.Request(CHAT, data=json.dumps(chat("gpt-urllib", "q")).encode(), headers={"content-type": "application/json"})).read()
            pool.request("POST", CHAT, body=json.dumps(chat("gpt-urllib3", "q")), headers={"content-type": "application/json", "x-fake-gzip": "1"}).json()
            streamed = pool.request("POST", CHAT, body=json.dumps(chat("gpt-urllib3-sse", "q", stream=True)), headers={"content-type": "application/json"}, preload_content=False)
            list(streamed.stream(16))
            streamed.release_conn()
            requests.post(CHAT, json=chat("gpt-requests", "q"), headers={"x-fake-gzip": "1"}).json()
            with requests.post(CHAT, json=chat("gpt-requests-sse", "q", stream=True), stream=True) as r:
                list(r.iter_lines())
            url = urllib.parse.urlsplit(CHAT)
            conn = http.client.HTTPConnection(url.hostname, url.port)
            conn.request("POST", url.path, body=json.dumps(chat("gpt-http-client", "q")), headers={"content-type": "application/json"})
            conn.getresponse().read()
            conn.close()
            requests.get(f"{M}/healthz")

        turn = one_turn(self, run, "clients")
        self.assertEqual(len(turn["calls"]), 6, "each request once, requests through urllib3 included")
        self.assertTrue(all(answered(c) and c["usage"]["output"] == 5 for c in turn["calls"]), "every answer read, compressed and chunked alike")
        self.assertTrue(all(c.get("prior", 0) + len(c["messages"]) == 2 for c in turn["calls"]), "each request read whole")
        self.assertTrue(all(c["error"] is None and c["first_token"] >= c["start"] for c in turn["calls"]))
        self.assertEqual([(s["method"], s["path"], s["status"]) for s in turn["spans"]], [("GET", "/healthz", 404)], "other requests are steps")

    def test_bedrock_through_boto3_whole_and_streamed(self):
        bedrock = boto3.client("bedrock-runtime", endpoint_url=f"{M}/aws", region_name="us-east-1", aws_access_key_id="AKIAEXAMPLEEXAMPLE00", aws_secret_access_key="x" * 40)
        claude = json.dumps({"anthropic_version": "bedrock-2023-05-31", "max_tokens": 50, "messages": USER})
        llama = json.dumps({"prompt": "Is my claim open?", "max_gen_len": 50})
        nova = [{"role": "user", "content": [{"text": "Is my claim open?"}]}]
        got = {}

        def run():
            got["converse"] = bedrock.converse(modelId="amazon.nova-pro-v1:0", messages=nova, system=[{"text": "You are the claims assistant."}])["output"]["message"]["content"][0]["text"]
            got["converse-stream"] = "".join(e["contentBlockDelta"]["delta"]["text"] for e in bedrock.converse_stream(modelId="amazon.nova-pro-v1:0", messages=nova)["stream"] if "contentBlockDelta" in e)
            got["invoke"] = json.loads(bedrock.invoke_model(modelId="anthropic.claude-sonnet", body=claude)["body"].read())["content"][0]["text"]
            events = [json.loads(e["chunk"]["bytes"]) for e in bedrock.invoke_model_with_response_stream(modelId="anthropic.claude-sonnet", body=claude)["body"]]
            got["invoke-stream"] = "".join(e["delta"].get("text", "") for e in events if e["type"] == "content_block_delta")
            got["llama"] = json.loads(bedrock.invoke_model(modelId="meta.llama3-70b", body=llama)["body"].read())["generation"]
            got["llama-stream"] = "".join(json.loads(e["chunk"]["bytes"])["generation"] for e in bedrock.invoke_model_with_response_stream(modelId="meta.llama3-70b", body=llama)["body"])

        turn = one_turn(self, run, "bedrock")
        self.assertEqual(set(got.values()), {ANSWER}, "the app read every answer as before")
        models = ["amazon.nova-pro-v1:0", "amazon.nova-pro-v1:0", "anthropic.claude-sonnet", "anthropic.claude-sonnet", "meta.llama3-70b", "meta.llama3-70b"]
        self.assertEqual([(c["provider"], c["model"], answered(c)) for c in turn["calls"]], [("bedrock", m, True) for m in models])
        self.assertEqual([c["usage"].get("output") for c in turn["calls"][:5]], [4, 4, 4, 4, 4], "tokens read from each body and stream")
        self.assertEqual(turn["calls"][0]["messages"][0], {"role": "system", "content": "You are the claims assistant."})

    def test_every_provider_protocol_through_each_client(self):
        # The calls of test/protocols.test.mjs, each sent by the next client in turn.
        calls = [
            ("/model/amazon.nova-pro-v1%3A0/converse", {"messages": [{"role": "user", "content": [{"text": "Is my claim open?"}]}], "system": [{"text": "You are the claims assistant."}], "inferenceConfig": {"maxTokens": 50}}, "amazon.nova-pro-v1:0"),
            ("/model/amazon.nova-pro-v1%3A0/converse-stream", {"messages": [{"role": "user", "content": [{"text": "Is my claim open?"}]}]}, "amazon.nova-pro-v1:0"),
            ("/model/anthropic.claude-sonnet/invoke", {"anthropic_version": "bedrock-2023-05-31", "max_tokens": 50, "messages": USER}, "anthropic.claude-sonnet"),
            ("/model/anthropic.claude-sonnet/invoke-with-response-stream", {"anthropic_version": "bedrock-2023-05-31", "max_tokens": 50, "messages": USER}, "anthropic.claude-sonnet"),
            ("/model/meta.llama3-70b/invoke", {"prompt": "Is my claim open?", "max_gen_len": 50}, "meta.llama3-70b"),
            ("/model/meta.llama3-70b/invoke-with-response-stream", {"prompt": "Is my claim open?", "max_gen_len": 50}, "meta.llama3-70b"),
            ("/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-vertex:rawPredict", {"anthropic_version": "vertex-2023-10-16", "max_tokens": 50, "messages": USER}, "claude-vertex"),
            ("/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-vertex:streamRawPredict", {"anthropic_version": "vertex-2023-10-16", "max_tokens": 50, "messages": USER, "stream": True}, "claude-vertex"),
            ("/v2/chat", {"model": "command-a", "messages": USER}, "command-a"),
            ("/v2/chat", {"model": "command-a", "messages": USER, "stream": True}, "command-a"),
            ("/v1/chat", {"model": "command-r", "message": "Is my claim open?", "chat_history": [{"role": "CHATBOT", "message": "Hello."}]}, "command-r"),
            ("/v1/chat", {"model": "command-r", "message": "Is my claim open?", "stream": True}, "command-r"),
            ("/generate", {"inputs": "Is my claim open?", "parameters": {"max_new_tokens": 20}}, None),
            ("/generate_stream", {"inputs": "Is my claim open?", "parameters": {"max_new_tokens": 20}}, None),
            ("/v1/completions", {"model": "gpt-3.5-turbo-instruct", "prompt": "Is my claim open?"}, "gpt-3.5-turbo-instruct"),
            ("/v1/completions", {"model": "gpt-3.5-turbo-instruct", "prompt": "Is my claim open?", "stream": True}, "gpt-3.5-turbo-instruct"),
            ("/api/generate", {"model": "llama3", "prompt": "Is my claim open?", "stream": True}, "llama3"),
        ]
        clients = [
            lambda url, body: httpx.post(url, json=body).read(),
            lambda url, body: requests.post(url, json=body).content,
            lambda url, body: urllib.request.urlopen(urllib.request.Request(url, data=json.dumps(body).encode(), headers={"content-type": "application/json"})).read(),
        ]

        def run():
            for i, (path, body, _) in enumerate(calls):
                clients[i % len(clients)](f"{M}/proto{path}", body)

        turn = one_turn(self, run, "protocols")
        self.assertEqual(len(turn["calls"]), len(calls), "every call read as a model call")
        for c, (path, _, model) in zip(turn["calls"], calls):
            self.assertTrue(answered(c), f"{path}: the answer")
            if model:
                self.assertEqual(c["model"], model, f"{path}: the model")
            if c["usage"].get("output") is not None:
                self.assertEqual(c["usage"]["output"], 4, f"{path}: output tokens")

    def test_cohere_through_its_sdk_whole_and_streamed(self):
        client = cohere.ClientV2(api_key="co-test", base_url=f"{M}/proto")

        def run():
            client.chat(model="command-a", messages=USER)
            list(client.chat_stream(model="command-a", messages=USER))

        turn = one_turn(self, run, "cohere")
        self.assertEqual([(c["model"], answered(c), c["usage"]["output"]) for c in turn["calls"]], [("command-a", True, 4)] * 2)

    def test_hugging_faces_hosted_inference_is_recognised_by_its_host(self):
        self.assertEqual(api_of("POST", "/models/meta-llama/Llama-3-8B", "https://api-inference.huggingface.co"), "completion")
        self.assertIsNone(api_of("POST", "/models/meta-llama/Llama-3-8B", "https://api.example.com"))

    def test_a_failed_answer_and_a_stream_cut_off_are_kept_with_what_went_wrong(self):
        def run():
            try:
                urllib.request.urlopen(urllib.request.Request(CHAT, data=json.dumps(chat("boom", "q")).encode(), headers={"content-type": "application/json"}))
            except urllib.error.HTTPError as e:
                with e:
                    e.read()
            with requests.post(CHAT, json=chat("gpt-test", "q", stream=True), stream=True) as r:
                next(r.iter_content(8))

        failed, cut = one_turn(self, run, "failures")["calls"]
        self.assertEqual((failed["error"]["status"], failed["error"]["message"]), (500, "boom"))
        self.assertEqual(cut["error"]["name"], "AbortError", "a stream the app stopped reading is marked cut off")


def tearDownModule():
    harness.stop()


if __name__ == "__main__":
    unittest.main()
