"""Each Python SDK, wrapped, against the local stand-in for its API (test/serve.mjs): the app gets what
the SDK gives it, and Cortad gets the turn with every call, its messages, output, usage and tool calls."""

import asyncio
import hashlib
import hmac
import json
import os
import subprocess
import sys
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))

VISIT = "01938f2a-7b3c-7d4e-9f00-123456789abc"
ASK = [{"role": "system", "content": "You help with motor claims."}, {"role": "user", "content": "Is my claim open?"}]


class Runtime(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = subprocess.Popen(["node", str(ROOT / "test/serve.mjs")], stdout=subprocess.PIPE, text=True)
        cls.origin = cls.server.stdout.readline().strip()
        os.environ.update(CORTAD_API_KEY="ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx", CORTAD_URL=cls.origin)
        import anthropic
        import openai
        from google import genai
        from cortad import deming

        cls.deming = deming
        cls.openai = deming.wrap(openai.OpenAI(api_key="sk", base_url=f"{cls.origin}/openai/v1", max_retries=0))
        cls.bare = openai.OpenAI(api_key="sk", base_url=f"{cls.origin}/openai/v1", max_retries=0)
        cls.aopenai = deming.wrap(openai.AsyncOpenAI(api_key="sk", base_url=f"{cls.origin}/openai/v1", max_retries=0))
        cls.anthropic = deming.wrap(anthropic.Anthropic(api_key="sk-ant", base_url=f"{cls.origin}/anthropic", max_retries=0))
        cls.google = deming.wrap(genai.Client(api_key="g", http_options={"base_url": f"{cls.origin}/google"}))

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        cls.server.wait()

    def turn_of(self, run):
        turn = self.deming.begin(user="u_42", conversation="c_1", input="Is my claim open?", visit=VISIT)
        output = run()
        turn.end(output)
        self.deming.flush()
        batches = json.load(urllib.request.urlopen(f"{self.origin}/__batches"))
        found = [t for b in batches for t in (b["body"].get("turns") or []) if t["id"] == turn.id]
        self.assertEqual(len(found), 1, "the turn reached Cortad, signed")
        key = os.environ["CORTAD_API_KEY"].encode()
        self.assertEqual(found[0]["user"], hmac.new(key, b"cortad:user:u_42", hashlib.sha256).hexdigest())
        self.assertEqual(found[0]["conversation"], hmac.new(key, b"cortad:conversation:c_1", hashlib.sha256).hexdigest())
        self.assertNotIn("u_42", json.dumps([b["body"] for b in batches]))
        self.assertEqual(found[0]["visit"], VISIT, "the page tag's visit goes with the turn")
        return found[0]

    def test_ids_leave_as_the_digests_every_runtime_makes(self):
        from cortad.wire import digester

        fixture = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "ids.json").read_text("utf-8"))
        digest = digester(fixture["key"])
        self.assertEqual([digest(c["kind"], c["id"]) for c in fixture["ids"]], [c["digest"] for c in fixture["ids"]])

    def test_identify_traits_go_with_later_turns(self):
        self.deming.identify("u_7", {"plan": "pro", "seats": 3})
        self.deming.identify("u_7", {"seats": 4})
        turn = self.deming.begin(user="u_7", input="Hi", properties={"plan": "team"})
        turn.end("Hello.")
        other = self.deming.begin(user="u_8", input="Hi")
        other.end("Hello.")
        self.deming.flush()
        batches = json.load(urllib.request.urlopen(f"{self.origin}/__batches"))
        sent = {t["id"]: t for b in batches for t in (b["body"].get("turns") or [])}
        self.assertEqual(sent[turn.id]["properties"], {"plan": "team", "seats": 4})
        self.assertIsNone(sent[other.id].get("properties"))

    def test_identify_keeps_the_people_named_last_however_many(self):
        self.deming.identify("first", {"plan": "old"})
        for i in range(25_000):
            self.deming.identify(f"p{i}", {"n": i})
        turns = []
        for user in ("p24999", "p15000", "first"):
            turn = self.deming.begin(user=user, input="Hi")
            turn.end("Hello.")
            turns.append(turn)
        self.deming.flush()
        batches = json.load(urllib.request.urlopen(f"{self.origin}/__batches"))
        sent = {t["id"]: t for b in batches for t in (b["body"].get("turns") or [])}
        self.assertEqual([sent[t.id].get("properties") for t in turns], [{"n": 24999}, {"n": 15000}, None])

    def test_openai_chat_same_result_and_recorded(self):
        bare = self.bare.chat.completions.create(model="gpt-test", messages=ASK, temperature=0.2)
        seen = {}
        turn = self.turn_of(lambda: seen.setdefault("r", self.openai.chat.completions.create(model="gpt-test", messages=ASK, temperature=0.2)).choices[0].message.content)
        self.assertEqual(seen["r"].model_dump(), bare.model_dump())
        call = turn["calls"][0]
        self.assertEqual((call["provider"], call["model"], call["settings"]), ("openai", "gpt-test", {"temperature": 0.2}))
        self.assertEqual(call["usage"], {"input": 12, "output": 5, "cached": 4, "reasoning": 0})
        self.assertEqual(call["output"][0]["content"], "Your claim is open.")

    def test_another_endpoint_through_the_openai_client(self):
        import openai

        azure = self.deming.wrap(openai.AzureOpenAI(api_key="az", azure_endpoint=self.origin, api_version="2024-10-21", azure_deployment="gpt-test", max_retries=0))
        turn = self.turn_of(lambda: azure.chat.completions.create(model="gpt-test", messages=ASK).choices[0].message.content)
        call = turn["calls"][0]
        self.assertEqual((call["provider"], call["model"], call["output"][0]["content"]), ("openai", "gpt-test", "Your claim is open."))

    def test_openai_stream_with_tool(self):
        tools = [{"type": "function", "function": {"name": "lookup_policy", "parameters": {"type": "object", "properties": {"id": {"type": "string"}}}}}]

        def run():
            messages = list(ASK)
            chunks = list(self.openai.chat.completions.create(model="gpt-test", messages=messages, tools=tools, stream=True, stream_options={"include_usage": True}))
            self.assertEqual(len(chunks), 5)
            messages += [{"role": "assistant", "content": None, "tool_calls": [{"id": "call_1", "type": "function", "function": {"name": "lookup_policy", "arguments": '{"id":"P-7"}'}}]},
                         {"role": "tool", "tool_call_id": "call_1", "content": '{"status":"open"}'}]
            return "".join(c.choices[0].delta.content or "" for c in self.openai.chat.completions.create(model="gpt-test", messages=messages, tools=tools, stream=True) if c.choices)

        turn = self.turn_of(run)
        self.assertEqual(turn["output"], "Your claim is open.")
        first, second = turn["calls"]
        self.assertEqual(first["finish"], "tool_calls")
        self.assertEqual(second["prior"], 2)
        self.assertEqual([(t["id"], t["name"], t["arguments"], t["result"]) for t in turn["tool_calls"]], [("call_1", "lookup_policy", {"id": "P-7"}, '{"status":"open"}')])

    def test_openai_helpers_and_responses(self):
        def run():
            self.openai.chat.completions.parse(model="gpt-test", messages=ASK)
            with self.openai.chat.completions.stream(model="gpt-test", messages=ASK) as s:
                s.get_final_completion()
            list(self.openai.responses.create(model="gpt-test", input="Is my claim open?", stream=True))
            return self.openai.responses.create(model="gpt-test", instructions="Be brief.", input="Is my claim open?").output_text

        turn = self.turn_of(run)
        self.assertEqual(len(turn["calls"]), 4)
        self.assertEqual(turn["calls"][2]["finish"], "completed")
        self.assertEqual(turn["calls"][3]["messages"][0], {"role": "system", "content": "Be brief."})

    def test_async_openai(self):
        async def run():
            r = await self.aopenai.chat.completions.create(model="gpt-test", messages=ASK)
            async for _ in await self.aopenai.chat.completions.create(model="gpt-test", messages=ASK, stream=True):
                pass
            return r.choices[0].message.content

        turn = self.turn_of(lambda: asyncio.run(run()))
        self.assertEqual([c["output"][0]["content"] for c in turn["calls"]], ["Your claim is open."] * 2)

    def test_anthropic(self):
        def run():
            plain = self.anthropic.messages.create(model="claude-test", max_tokens=100, system="Be brief.", messages=[{"role": "user", "content": "Is my claim open?"}])
            list(self.anthropic.messages.create(model="claude-test", max_tokens=100, messages=[{"role": "user", "content": "Is my claim open?"}], stream=True))
            with self.anthropic.messages.stream(model="claude-test", max_tokens=100, messages=[{"role": "user", "content": "Is my claim open?"}]) as s:
                s.get_final_message()
            return plain.content[0].text

        turn = self.turn_of(run)
        self.assertEqual(len(turn["calls"]), 3)
        for c in turn["calls"]:
            self.assertEqual(c["output"][0]["content"][0]["text"], "Your claim is open.")
            self.assertEqual(c["usage"], {"input": 13, "output": 5, "cached": 3})
            self.assertEqual(c["finish"], "end_turn")

    def test_google(self):
        def run():
            plain = self.google.models.generate_content(model="gemini-test", contents="Is my claim open?", config={"temperature": 0.1, "system_instruction": "Be brief."})
            text = "".join(c.text for c in self.google.models.generate_content_stream(model="gemini-test", contents="Is my claim open?"))
            self.assertEqual(text, "Your claim is open.")
            self.google.chats.create(model="gemini-test").send_message("Is my claim open?")
            asyncio.run(self.google.aio.models.generate_content(model="gemini-test", contents="Is my claim open?"))
            return plain.text

        turn = self.turn_of(run)
        self.assertEqual(len(turn["calls"]), 4)
        self.assertEqual(turn["calls"][0]["settings"], {"temperature": 0.1})
        self.assertEqual(turn["calls"][1]["output"][0]["parts"][0]["text"], "Your claim is open.")
        self.assertEqual(turn["calls"][1]["usage"], {"input": 8, "output": 5, "reasoning": 1})

    def test_failure_reaches_the_app_and_is_recorded(self):
        import openai

        def run():
            with self.assertRaises(openai.InternalServerError):
                self.openai.chat.completions.create(model="boom", messages=ASK)
            return "sorry"

        self.assertEqual(self.turn_of(run)["calls"][0]["error"]["status"], 500)

    def test_otlp_gives_the_exporter_a_traces_token(self):
        # The same token js/deming.mjs gives (test/wire.test.mjs), and the one /v1/traces checks.
        token = "ct_trc_TESTKEY1.f9781c3430a08fc138db82d83c85ce438d09926c2227acfe8aff374e8469b50d"
        self.assertEqual(self.deming.otlp(), {"endpoint": f"{self.origin}/api/v1/traces", "headers": {"Authorization": f"Bearer {token}"}})

    def test_ids_carry_the_apps_span_ids_down(self):
        from opentelemetry import trace
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import SimpleSpanProcessor
        from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

        exporter = InMemorySpanExporter()
        provider = TracerProvider()
        provider.add_span_processor(self.deming.ids)
        provider.add_span_processor(SimpleSpanProcessor(exporter))
        tracer = provider.get_tracer("app")
        root = tracer.start_span("POST /chat", attributes={"gen_ai.conversation.id": "chat-7", "user.id": "customer-42", "cortad.visit": "01938f2a-7b3c"})
        step = tracer.start_span("step", context=trace.set_span_in_context(root))
        chat = tracer.start_span("chat", context=trace.set_span_in_context(step), attributes={"user.id": "someone-else"})
        for s in (chat, step, root):
            s.end()
        c, st, _ = exporter.get_finished_spans()
        self.assertEqual((st.attributes["gen_ai.conversation.id"], st.attributes["cortad.visit"]), ("chat-7", "01938f2a-7b3c"))
        self.assertEqual((c.attributes["gen_ai.conversation.id"], c.attributes["user.id"]), ("chat-7", "someone-else"))

    def test_health_mask_and_hide(self):
        script = (
            "import sys; sys.path.insert(0, sys.argv[1]); from cortad import deming\n"
            "t = deming.begin(input='Hi, my name is Ana Ruiz. Ruiz is my surname.')\n"
            "deming.hide('Ana Ruiz', ['  '], 7)\n"
            "t.end('Ruiz, your results are in.')\n"
            "deming.hide('results')\n"
            "deming.flush()\n"
            "print(t.id)"
        )

        def run(mask):
            out = subprocess.run([sys.executable, "-c", script, str(ROOT / "python")], env={**os.environ, "CORTAD_MASK": mask}, capture_output=True, text=True, check=True)
            batches = json.load(urllib.request.urlopen(f"{self.origin}/__batches"))
            sent = {t["id"]: t for b in batches for t in (b["body"].get("turns") or [])}
            return sent[out.stdout.strip()], out.stderr

        health, said = run("health")
        self.assertEqual(health["mask"], "health")
        self.assertEqual(health["input"], "Hi, my name is [redacted:name]. [redacted:hidden] is my surname.")
        self.assertEqual(health["output"], "[redacted:hidden], your results are in.", "hide after the turn ended changes nothing")
        self.assertEqual(said, "cortad: hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.\n")
        misspelled, said = run(" Helth ")
        self.assertEqual(misspelled["mask"], "health")
        self.assertIn('CORTAD_MASK is set but is not "health", so health masking is on anyway. Set it to health to silence this, or unset it to turn masking off.', said)
        off, _ = run("")
        self.assertNotIn("mask", off)
        self.assertEqual(off["input"], "Hi, my name is [redacted:hidden]. [redacted:hidden] is my surname.")

    def test_hide_warns_once_outside_a_request_and_once_past_its_limits(self):
        script = (
            "import sys; sys.path.insert(0, sys.argv[1]); from cortad import deming\n"
            "deming.hide('Ana Ruiz')\n"
            "deming.hide('Ana Ruiz')\n"
            "names = ['Patient' + chr(65 + i % 26) + chr(65 + i // 26) for i in range(105)]\n"
            "t = deming.begin(input=' '.join(names))\n"
            "deming.hide(names)\n"
            "deming.hide('x' * 201)\n"
            "t.end('ok')\n"
            "deming.flush()\n"
            "print(t.id)"
        )
        out = subprocess.run([sys.executable, "-c", script, str(ROOT / "python")], env=dict(os.environ), capture_output=True, text=True, check=True)
        self.assertEqual(out.stderr, (
            "cortad: hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.\n"
            "cortad: hide holds at most 100 phrases of 200 characters; the rest are not masked.\n"
        ))
        batches = json.load(urllib.request.urlopen(f"{self.origin}/__batches"))
        sent = {t["id"]: t for b in batches for t in (b["body"].get("turns") or [])}
        self.assertEqual(sent[out.stdout.strip()]["input"].split(" ").count("[redacted:hidden]"), 100)

    def test_no_key_leaves_the_client_untouched(self):
        script = "import sys; sys.path.insert(0, sys.argv[1]); import openai; from cortad import deming; c = openai.OpenAI(api_key='x'); r = c.chat.completions; post = r._post; deming.wrap(c); t = deming.begin(user='u'); t.end('a'); deming.signal(t.id, 'x'); deming.flush(); print(r._post == post and deming.otlp() is None)"
        env = {k: v for k, v in os.environ.items() if k != "CORTAD_API_KEY"}
        out = subprocess.run([sys.executable, "-c", script, str(ROOT / "python")], env=env, capture_output=True, text=True, check=True)
        self.assertEqual(out.stdout.strip(), "True")


if __name__ == "__main__":
    unittest.main()
