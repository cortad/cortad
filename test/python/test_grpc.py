"""Gemini over gRPC through Google's own client (google-ai-generativelanguage on grpcio), sync and
asyncio, whole, streamed and refused, seen with nothing but `import cortad.auto`. The stand-in answers
with bytes Google's protobuf definitions encoded (test/fixtures/grpc.json), as test/grpc.test.mjs."""

import harness  # noqa: I001  first: it imports cortad.auto before any client

import asyncio
import json
import unittest
from concurrent import futures

import grpc
from google.ai import generativelanguage_v1beta as glm
from google.ai.generativelanguage_v1beta.services.generative_service.transports import GenerativeServiceGrpcAsyncIOTransport, GenerativeServiceGrpcTransport

from harness import ROOT, chat_id, deming, turns_after

FIXTURES = json.loads((ROOT / "test/fixtures/grpc.json").read_text())["gemini"]


def unary(request, context):
    if b"quota" in request:
        context.abort(grpc.StatusCode.RESOURCE_EXHAUSTED, "Quota exceeded")
    return bytes.fromhex(FIXTURES["response"])


def stream(request, context):
    for answer in FIXTURES["stream"]:
        yield bytes.fromhex(answer)


class Handler(grpc.GenericRpcHandler):
    def service(self, details):
        if details.method.endswith("/StreamGenerateContent"):
            return grpc.unary_stream_rpc_method_handler(stream)
        return grpc.unary_unary_rpc_method_handler(unary)


SERVER = grpc.server(futures.ThreadPoolExecutor(4))
SERVER.add_generic_rpc_handlers((Handler(),))
PORT = SERVER.add_insecure_port("127.0.0.1:0")
SERVER.start()
TARGET = f"127.0.0.1:{PORT}"
ASK = glm.GenerateContentRequest(
    model="models/gemini-2.0-flash",
    system_instruction=glm.Content(parts=[glm.Part(text="You are the claims assistant.")]),
    contents=[glm.Content(role="user", parts=[glm.Part(text="Is my claim open?")])],
    generation_config=glm.GenerationConfig(temperature=0.7, max_output_tokens=64),
)
REFUSED = glm.GenerateContentRequest(model="models/gemini-2.0-flash", contents=[glm.Content(role="user", parts=[glm.Part(text="quota")])])


def turn_of(test, run, conversation):
    turns = [t for t in turns_after(lambda: deming.run(run, conversation=conversation), wait=0.3) if t["conversation"] == chat_id(conversation)]
    test.assertEqual(len(turns), 1, "one turn")
    return turns[0]


class Gemini(unittest.TestCase):
    def check(self, turn):
        whole, streamed, refused = turn["calls"]
        for c in (whole, streamed):
            self.assertEqual(c["provider"], "google")
            self.assertEqual(c["model"], "gemini-2.0-flash-001")
            self.assertEqual(c["output"][0]["parts"][0]["text"], "Your claim is open.")
            self.assertEqual(c["usage"]["input"], 12)
            self.assertEqual(c["settings"]["temperature"], 0.7)
        self.assertEqual(whole["messages"][0]["role"], "system")
        self.assertEqual(refused["error"]["message"], "Quota exceeded")

    def test_sync_client(self):
        client = glm.GenerativeServiceClient(transport=GenerativeServiceGrpcTransport(channel=grpc.insecure_channel(TARGET)))

        def run():
            client.generate_content(ASK)
            for _ in client.stream_generate_content(ASK):
                pass
            try:
                client.generate_content(REFUSED)
            except Exception:
                pass

        self.check(turn_of(self, run, "grpc-sync"))

    def test_asyncio_client(self):
        async def run():
            client = glm.GenerativeServiceAsyncClient(transport=GenerativeServiceGrpcAsyncIOTransport(channel=grpc.aio.insecure_channel(TARGET)))
            await client.generate_content(ASK)
            async for _ in await client.stream_generate_content(ASK):
                pass
            try:
                await client.generate_content(REFUSED)
            except Exception:
                pass
            await asyncio.sleep(0.05)

        self.check(turn_of(self, lambda: asyncio.run(run()), "grpc-asyncio"))


if __name__ == "__main__":
    try:
        unittest.main(verbosity=1, exit=False)
    finally:
        SERVER.stop(0)
        harness.stop()
