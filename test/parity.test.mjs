import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { describe } from "../js/describe.mjs";
import { encode } from "../js/encode.mjs";
import { HEALTH, cleaner, keyed } from "../js/health.mjs";
import { fromRaw } from "../js/raw.mjs";
import { messageOf } from "../js/history.mjs";
import { plain as plainText } from "../js/infer.mjs";
import { mask } from "../js/masking.mjs";
import { PII, personal, scrub } from "../js/pii.mjs";
import { shape } from "../js/shapes.mjs";
import { apiOf } from "../js/capture/match.mjs";
import { PY_VERSION, VERSION } from "../js/version.mjs";
import { protocols } from "./protocols.mjs";

// describe in Node and in Python read the same rules.json and must write the same deming.json,
// byte for byte, on every fixture project.

const FIXTURES = new URL("../fixtures/", import.meta.url).pathname;
const PYTHON = new URL("../python/", import.meta.url).pathname;
const script = `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.describe import describe
sys.stdout.write(json.dumps(describe(sys.argv[2])["preview"], indent=2, ensure_ascii=False) + "\\n")`;

for (const name of readdirSync(FIXTURES)) {
  test(`${name}: Node and Python write the same preview`, async () => {
    const root = `${FIXTURES}${name}`;
    const node = `${JSON.stringify((await describe(root)).preview, null, 2)}\n`;
    const python = execFileSync("python3", ["-I", "-c", script, PYTHON, root], { encoding: "utf8" });
    assert.equal(python, node);
  });
}

test("Cortad's own keys, setup codes and traces tokens are masked, in Node and in Python alike", () => {
  const text = [
    `const ingest = "ct_ing_Fx7Q2m9Ka1b2c3d4e5f6g7h8i9j0k1l2";`,
    `headers: { Authorization: "Bearer ct_trc_Fx7Q2m9K.${"ab12".repeat(16)}" }`,
    "npx -y cortad describe ct_set_Q2M9XDK7abcdefgh",
  ].join("\n");
  const node = mask(text);
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.masking import mask
text, found = mask(sys.argv[2])
sys.stdout.write(json.dumps({"text": text, "found": found}))`, PYTHON, text], { encoding: "utf8" }));
  assert.deepEqual(python, node);
  assert.doesNotMatch(node.text, /ct_(ing|trc|set)_/);
  assert.deepEqual(node.found.map((f) => f.line), [0, 1, 2]);
});

test("an export line reads as the same message, or as none, in Node and in Python", () => {
  const lines = [
    '{"conversation": "c_1", "user": "u_42", "role": "user", "text": "My claim was denied.", "at": "2026-11-30T10:04:00Z"}',
    '{"conversation": 7, "role": "assistant", "text": "Let me look.", "at": "2026-12-01 09:00:00.123456+05:30"}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": "2026-12-01T09:00:00-0700"}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": "2026-12-01 09:00"}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": 1765015200000}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": 1765015200000.0}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": "2026-02-30 09:00:00Z"}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": "1969-12-31T23:59:59Z"}',
    '{"conversation": "c_2", "role": "tool", "text": "{}", "at": "2026-12-01T09:00:00Z"}',
    '{"conversation": "", "role": "user", "text": "Hi", "at": "2026-12-01T09:00:00Z"}',
    '{"conversation": true, "role": "user", "text": "Hi", "at": "2026-12-01T09:00:00Z"}',
    '{"conversation": "c_2", "role": "user", "text": "  ", "at": "2026-12-01T09:00:00Z"}',
    "[1, 2]",
    "not json",
  ];
  const node = lines.map(messageOf);
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.history import message_of
sys.stdout.write(json.dumps([message_of(l) for l in json.loads(sys.argv[2])]))`, PYTHON, JSON.stringify(lines)], { encoding: "utf8" }));
  assert.deepEqual(python, node);
  assert.deepEqual(node.map((m) => m?.at ?? null), [
    "2026-11-30T10:04:00.000Z", "2026-12-01T03:30:00.123Z", "2026-12-01T16:00:00.000Z", "2026-12-01T09:00:00.000Z",
    "2025-12-06T10:00:00.000Z", "2025-12-06T10:00:00.000Z", null, null, null, null, null, null, null, null,
  ]);
});

test("the masks every turn passes through are the same list, in the same order, and mask alike in Node and in Python", () => {
  const text = "Mail jo@example.com or call +1 (415) 555-0100. Card 4111 1111 1111 1111, order 1234 5678 9012 3456. Key sk-abcdefghijklmnopqrstuvwx from 10.0.0.1, Bearer abcdefghijklmnop, SSN 123-45-6789.";
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.pii import PII, scrub
sys.stdout.write(json.dumps({"pii": PII, "text": scrub(sys.argv[2])}))`, PYTHON, text], { encoding: "utf8" }));
  assert.deepEqual(python.pii, PII);
  assert.equal(python.text, scrub(text));
  assert.match(python.text, /order 1234 5678 9012 3456/, "a number that fails the card check is left alone");
  assert.equal(scrub("اتصل على 0792004566 أو 020 7946 0958، 01-02-2024"), "اتصل على [redacted:phone] أو [redacted:phone]، 01-02-2024", "a number written the local way, as most of the world writes it");
});

test("a decimal's fraction and a date with its time are no phone number, in Node and in Python alike, and a local number still is", () => {
  const texts = [
    "p=0.0123456789", "confidence 0.0123456789", "call 0792004566 now", "Tel.0792004566", "Tel.020 7946 0958", "05-11-2026 09:15",
    "on 01-02-2024 10:30 the call", "06-12-34-56-78", "090-1234-5678", "call 07-92-004566 now", "05-11-2026 0792004566", "order 12345 0792004566",
  ];
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.pii import scrub
sys.stdout.write(json.dumps([scrub(t) for t in json.loads(sys.argv[2])]))`, PYTHON, JSON.stringify(texts)], { encoding: "utf8" }));
  assert.deepEqual(texts.map(scrub), [
    "p=0.0123456789", "confidence 0.0123456789", "call [redacted:phone] now", "Tel.[redacted:phone]", "Tel.[redacted:phone]", "05-11-2026 09:15",
    "on 01-02-2024 10:30 the call", "[redacted:phone]", "[redacted:phone]", "call [redacted:phone] now", "05-11-2026 [redacted:phone]", "order 12345 [redacted:phone]",
  ]);
  assert.deepEqual(python, texts.map(scrub));
  const phoneAt = (index) => [{ label: "phone", index }];
  assert.deepEqual(
    texts.map(personal),
    [[], [], phoneAt(5), phoneAt(4), phoneAt(4), [], [], phoneAt(0), phoneAt(0), phoneAt(5), phoneAt(11), phoneAt(12)],
    "describe reports the phone numbers alone",
  );
});

test("a card candidate that fails the Luhn check is no card, and a number at its start or inside it is still found, in Node and in Python alike", () => {
  const cases = [
    ["415-555-0100 1234", "[redacted:phone] 1234", [{ label: "phone", index: 0 }]],
    ["0792004566 12345", "[redacted:phone] 12345", [{ label: "phone", index: 0 }]],
    ["020 7946 0958 12", "[redacted:phone] 12", [{ label: "phone", index: 0 }]],
    ["order 12345 123-45-6789", "order 12345 [redacted:ssn]", [{ label: "ssn", index: 12 }]],
    ["ref 123456789 020 7946 0958", "ref 123456789 [redacted:phone]", [{ label: "phone", index: 14 }]],
    // The phone from 05 overlaps the one from 07, so the date goes with the number.
    ["on 05-12-2026 07 92 00 45 66", "on [redacted:phone]", [{ label: "phone", index: 3 }]],
    ["account 1234567890 07 92 00 45 66", "account 1234567890 [redacted:phone]", [{ label: "phone", index: 19 }]],
    ["order 1234 5678 9012 3456 ok", "order 1234 5678 9012 3456 ok", []],
    // The phone from 05 overlaps the card from 11.
    ["05-11-2026 020 7946 0958", "[redacted:phone]", [{ label: "phone", index: 0 }]],
  ];
  const texts = cases.map(([text]) => text);
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.pii import scrub
sys.stdout.write(json.dumps([scrub(t) for t in json.loads(sys.argv[2])]))`, PYTHON, JSON.stringify(texts)], { encoding: "utf8" }));
  assert.deepEqual(texts.map(scrub), cases.map(([, masked]) => masked));
  assert.deepEqual(python, texts.map(scrub));
  assert.deepEqual(texts.map(personal), cases.map(([, , found]) => found), "describe reports what scrub masks");
});

// Random texts built from the pieces each pattern looks for, and the boundaries around them.
const PIECES = ["Bearer ", "\u00a0", " ", "\u2003", "\n", "ana@example.com", "x.ana@mail.example.co.uk", "4111 1111 1111 1111", "1234 5678 9012 3456", "123-45-6789", "http://u:p@h/", "https://user:pw@db.local:5432/x", "+1 (415) 555-0100", "415.555.0100", "10.0.0.12", "AKIAABCDEFGHIJKLMNOP", "ghp_abcdefghijklmnop1234", "xoxb-1234567890-abc", `AIza${"a".repeat(35)}`, "sk-proj-abcdefghijklmnop1234", "pk_live_abcdefghijklmnopqrst", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop", "GB82WEST12345698765432", "a".repeat(31), "b".repeat(33), "chatcmpl-0123456789abcdefghijklmnopqrstuv", "\u00e9", "\u65e5\u672c", "@", ".", "-", "_", ":", "/", "x", "1", "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----", "ftp://a:b@c", "a@b.c", "user+tag@sub.example.com"];
function randomTexts(n, seed = 7) {
  const next = (m) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % m; };
  return Array.from({ length: n }, () => Array.from({ length: 2 + next(8) }, () => PIECES[next(PIECES.length)]).join(""));
}

test("3,000 random texts mask alike in Node and in Python", () => {
  const texts = randomTexts(3000);
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.pii import scrub
sys.stdout.write(json.dumps([scrub(t) for t in json.load(sys.stdin)]))`, PYTHON], { input: JSON.stringify(texts), encoding: "utf8" }));
  assert.deepEqual(python, texts.map(scrub));
});

// Turns as Node holds them, rebuilt in Python from the same bytes and shaped there: calls seen on the
// network, realtime answers with their socket's events, steps, and what the person received.
const SHAPE = `import base64, json, sys
sys.path.insert(0, sys.argv[1])
from types import SimpleNamespace
from cortad.capture.net import Call, Step
from cortad.encode import encode
from cortad.pii import scrub
from cortad.shapes import shape
s = lambda ms: ms / 1000
raw = lambda parts: [base64.b64decode(p) for p in parts]
def call(c):
    if "events" in c:
        return SimpleNamespace(**{"model": None, **c, "events": [(e["out"], e["data"]) for e in c["events"]], "start": s(c["start"]), "end": s(c["end"])})
    out = Call(c["provider"], c["host"], c["api"], c["path"])
    out.start, out.first, out.end = s(c["start"]), s(c["first"]), s(c["end"])
    h = c["http"]
    out.http.update(sent=raw(h["sent"]), got=raw(h["got"]), status=h["status"], type=h["type"], encoding=h.get("encoding"))
    return out
def step(x):
    out = Step(x["method"], x["host"], x["path"])
    out.start, out.end, out.status = s(x["start"]), s(x["end"]), x["status"]
    return out
shaped = []
for t in json.loads(sys.argv[2]):
    t.update(start=s(t["start"]), finish=s(t["finish"]), calls=[call(c) for c in t["calls"]], spans=[step(x) for x in t.get("spans") or []])
    for key in ("delivered",):
        if t.get(key):
            t[key]["parts"] = raw(t[key]["parts"])
    if t.get("body"):
        t["body"] = raw(t["body"])
    t.setdefault("conversation", None)
    t.setdefault("user", None)
    shaped.append(json.loads(encode(shape(SimpleNamespace(**t)), scrub)))
sys.stdout.write(json.dumps(shaped))`;
const b64 = (b) => Buffer.from(b).toString("base64");
const forPython = (t) => ({
  ...t,
  ...(t.delivered ? { delivered: { ...t.delivered, parts: t.delivered.parts.map(b64) } } : {}),
  ...(t.body ? { body: t.body.map(b64) } : {}),
  calls: t.calls.map((c) => (c.http ? { ...c, http: { ...c.http, sent: c.http.sent.map(b64), got: c.http.got.map(b64) } } : c)),
});
const inPython = (turns) => JSON.parse(execFileSync("python3", ["-I", "-c", SHAPE, PYTHON, JSON.stringify(turns.map(forPython))], { encoding: "utf8" }));
const inNode = (turns) => turns.map((t) => JSON.parse(encode(shape({ ...t, calls: t.calls.map((c) => ({ ...c, ...(c.http ? { http: { ...c.http } } : {}) })) }), scrub)));
// Python sends null where Node leaves a key out; the API reads both alike.
const set = (v) => (Array.isArray(v) ? v.map(set) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, set(x)])) : v);
const AT = 1_765_000_000_000;

// One request as the app sent it and the bytes that came back, read in Node and in Python: a JSON
// answer (compressed, after a failure the SDK retried) and a stream of events, in a turn Cortad opened.
test("a captured call's bytes shape into the same turn in Node and in Python", () => {
  const ask = JSON.stringify({ model: "gpt-test", messages: [{ role: "system", content: "You are the claims assistant." }, { role: "user", content: "Is my claim open? Mail jo@example.com" }], temperature: 0.2, user: "jo@example.com", metadata: { user: { email: "jo@example.com" } } });
  const answer = JSON.stringify({ id: "c1", model: "gpt-test", choices: [{ index: 0, message: { role: "assistant", content: "Your claim is open." }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 5 } });
  const events = [
    { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "claude-test", content: [], usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Your claim " } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "is open." } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
  ];
  const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const claude = JSON.stringify({ model: "claude-test", max_tokens: 50, stream: true, messages: [{ role: "user", content: "Summarise it." }] });
  const call = (api, host, path, sent, got, status, type, encoding, start) => ({ provider: api.split(".")[0], host, api, path, start, first: start + 250, end: start + 500, http: { sent: [Buffer.from(sent)], got: [got], bytes: 0, status, type, encoding } });
  const calls = [
    call("openai.chat", "api.example.com", "/v1/chat/completions", ask, Buffer.from(JSON.stringify({ error: { message: "overloaded" } })), 500, "application/json", undefined, AT),
    call("openai.chat", "api.example.com", "/v1/chat/completions", ask, gzipSync(answer), 200, "application/json", "gzip", AT + 1000),
    call("anthropic.messages", "api.anthropic.com", "/v1/messages", claude, Buffer.from(sse), 200, "text/event-stream", undefined, AT + 2000),
  ];
  const delivered = Buffer.from('data: {"type":"chunk","content":"Your claim "}\n\ndata: {"type":"chunk","content":"is open."}\n\n');
  const turn = { id: "t1", auto: true, start: AT, finish: AT + 3000, user: "u_7", user_source: "token", status: 200, visit: "01938f2a-7b3c", delivered: { type: "text/event-stream", parts: [delivered] }, spans: [{ kind: "http", method: "GET", host: "db.example.com", path: "/policies", start: AT + 500, status: 200, end: AT + 750 }], calls };
  const [node] = inNode([turn]);
  assert.deepEqual(set(inPython([turn])[0]), set(node));
  assert.deepEqual(node.calls.map((c) => [c.model, c.retries, c.error, plainText(c.output)]), [["gpt-test", 1, null, "Your claim is open."], ["claude-test", undefined, null, "Your claim is open."]], "the retry is one call, and both answers were read");
  assert.equal(node.primary, 1);
  assert.equal(node.input, "Summarise it.");
  assert.ok(node.gists.answers.length && node.calls[0].messages[1].content.includes("[redacted:email]"));
  assert.doesNotMatch(JSON.stringify(node), /jo@example\.com/, "an end user's id the app gave the model, and what lies under a kept name, are masked");
});

test("an email address under a name the mask keeps is masked, in Node and in Python alike, and every other id stays", () => {
  const value = { id: "chat:jo@example.com", conversation: "c_1", messages: [{ role: "user", name: "jo@example.com", content: "hi" }, { role: "tool", name: "lookup_policy", tool_call_id: "call_0123456789abcdefghijklmnopqrstuv", content: "{}" }], links: ["0123456789abcdef0123456789abcdef"] };
  const node = encode(value, scrub);
  const python = execFileSync("python3", ["-I", "-c", `import sys, json
sys.path.insert(0, sys.argv[1])
from cortad.encode import encode
from cortad.pii import scrub
sys.stdout.write(encode(json.loads(sys.argv[2]), scrub))`, PYTHON, JSON.stringify(value)], { encoding: "utf8" });
  assert.equal(python, node);
  assert.deepEqual(JSON.parse(node), { ...value, id: "chat:[redacted:email]", messages: [{ ...value.messages[0], name: "[redacted:email]" }, value.messages[1]] });
});

// Every provider protocol the capture reads (test/protocols.test.mjs), as its stand-in answers it.
const user = [{ role: "user", content: "Is my claim open?" }];
const PROTOCOLS = [
  ["/model/amazon.nova-pro-v1%3A0/converse", { messages: [{ role: "user", content: [{ text: "Is my claim open?" }] }], system: [{ text: "You are the claims assistant." }], inferenceConfig: { maxTokens: 50 } }],
  ["/model/amazon.nova-pro-v1%3A0/converse-stream", { messages: [{ role: "user", content: [{ text: "Is my claim open?" }] }] }],
  ["/model/anthropic.claude-sonnet/invoke", { anthropic_version: "bedrock-2023-05-31", max_tokens: 50, messages: user }],
  ["/model/anthropic.claude-sonnet/invoke-with-response-stream", { anthropic_version: "bedrock-2023-05-31", max_tokens: 50, messages: user }],
  ["/model/meta.llama3-70b/invoke", { prompt: "Is my claim open?", max_gen_len: 50 }],
  ["/model/meta.llama3-70b/invoke-with-response-stream", { prompt: "Is my claim open?", max_gen_len: 50 }],
  ["/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-vertex:rawPredict", { anthropic_version: "vertex-2023-10-16", max_tokens: 50, messages: user }],
  ["/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-vertex:streamRawPredict", { anthropic_version: "vertex-2023-10-16", max_tokens: 50, messages: user, stream: true }],
  ["/v2/chat", { model: "command-a", messages: user }],
  ["/v2/chat", { model: "command-a", messages: user, stream: true }],
  ["/v1/chat", { model: "command-r", message: "Is my claim open?", chat_history: [{ role: "CHATBOT", message: "Hello." }], preamble: "You are the claims assistant." }],
  ["/v1/chat", { model: "command-r", message: "Is my claim open?", stream: true }],
  ["/generate", { inputs: "Is my claim open?", parameters: { max_new_tokens: 20 } }],
  ["/generate_stream", { inputs: "Is my claim open?", parameters: { max_new_tokens: 20 } }],
  ["/v1/completions", { model: "gpt-3.5-turbo-instruct", prompt: "Is my claim open?" }],
  ["/v1/completions", { model: "gpt-3.5-turbo-instruct", prompt: "Is my claim open?", stream: true }],
  ["/api/generate", { model: "llama3", prompt: "Is my claim open?", stream: true }],
  ["/models/meta-llama/Llama-3-8B", { inputs: "Is my claim open?" }, "api-inference.huggingface.co"],
];

// What a stand-in wrote, as the network would carry it.
function answered(path, body) {
  const res = { type: undefined, got: [], writeHead(status, headers) { this.type = headers?.["content-type"]; }, write(c) { this.got.push(Buffer.from(c)); }, end(c) { if (c) this.got.push(Buffer.from(c)); } };
  protocols(path, body, res);
  return res;
}

test("every provider's own protocol, whole and streamed, shapes alike in Node and in Python", () => {
  const turns = PROTOCOLS.map(([path, body, host = "api.example.com"], i) => {
    const { type, got } = answered(path, body);
    const api = apiOf("POST", path, host);
    return { id: `p${i}`, auto: true, start: AT, finish: AT + 1000, calls: [{ provider: "test", host, api, path, start: AT, first: AT + 100, end: AT + 500, http: { sent: [Buffer.from(JSON.stringify(body))], got, bytes: 0, status: 200, type } }] };
  });
  const node = inNode(turns);
  assert.deepEqual(inPython(turns).map(set), node.map(set));
  node.forEach((t, i) => {
    assert.equal(t.calls.length, 1, `${PROTOCOLS[i][0]}: read as a model call`);
    assert.equal(t.output, "Your claim is open.", `${PROTOCOLS[i][0]}: the answer`);
  });
});

test("realtime answers and a request body's ids shape alike in Node and in Python", () => {
  const out = (o) => ({ out: true, data: JSON.stringify(o) });
  const got = (o) => ({ out: false, data: JSON.stringify(o) });
  const openai = [
    out({ type: "session.update", session: { instructions: "You are the claims assistant.", tools: [{ type: "function", name: "lookup_policy" }] } }),
    out({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: "Is my claim open?" }] } }),
    got({ type: "response.done", response: { status: "completed", output: [{ type: "function_call", call_id: "c1", name: "lookup_policy", arguments: '{"id":"P-7"}' }], usage: { input_tokens: 7, output_tokens: 2 } } }),
    out({ type: "conversation.item.create", item: { type: "function_call_output", call_id: "c1", output: '{"open":true}' } }),
    got({ type: "conversation.item.input_audio_transcription.completed", transcript: "And when will it close?" }),
    got({ type: "response.done", response: { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Your claim is open." }] }], usage: { input_tokens: 9, output_tokens: 4 } } }),
  ];
  const gemini = [
    out({ setup: { model: "models/gemini-live", systemInstruction: { parts: [{ text: "You are the claims assistant." }] } } }),
    out({ clientContent: { turns: [{ role: "user", parts: [{ text: "Is my claim open?" }] }], turnComplete: true } }),
    got({ serverContent: { modelTurn: { parts: [{ text: "Your claim " }] } } }),
    got({ toolCall: { functionCalls: [{ id: "f1", name: "lookup_policy", args: { id: "P-7" } }] } }),
    got({ serverContent: { modelTurn: { parts: [{ text: "is open." }] }, turnComplete: true } }),
    got({ usageMetadata: { promptTokenCount: 7, responseTokenCount: 4 } }),
  ];
  const socket = (kind, events) => ({ id: `rt-${kind}`, auto: true, start: AT, finish: AT + 900, conversation: `realtime:${kind}`, conversation_source: "request", calls: [{ provider: kind === "gemini" ? "google" : "openai", host: "api.example.com", api: `realtime.${kind}`, path: "/v1/realtime", model: kind === "gemini" ? undefined : "gpt-realtime", events, start: AT, end: AT + 900 }] });
  const ask = JSON.stringify({ model: "gpt-test", messages: user });
  const answer = JSON.stringify({ model: "gpt-test", choices: [{ message: { role: "assistant", content: "Your claim is open." }, finish_reason: "stop" }] });
  const bodied = { id: "b1", auto: true, start: AT, finish: AT + 600, body: [Buffer.from('{"id":"chat-'), Buffer.from('k9","messages":[],"userId":"u_body"}')], calls: [{ provider: "openai", host: "api.example.com", api: "openai.chat", path: "/v1/chat/completions", start: AT, first: AT + 100, end: AT + 500, http: { sent: [Buffer.from(ask)], got: [Buffer.from(answer)], bytes: 0, status: 200, type: "application/json" } }] };
  const turns = [socket("openai", openai), socket("gemini", gemini), bodied];
  const node = inNode(turns);
  assert.deepEqual(inPython(turns).map(set), node.map(set));
  const [rt, live, body] = node;
  assert.deepEqual([rt.calls[0].output[0].content, rt.calls[0].usage.output, rt.calls[0].model], ["Your claim is open.", 4, "gpt-realtime"]);
  assert.deepEqual([live.calls[0].output[0].content, live.calls[0].usage.output, live.tool_calls.length], ["Your claim is open.", 4, 1]);
  assert.deepEqual([body.conversation, body.conversation_source, body.user, body.user_source], ["chat-k9", "request", undefined, undefined], "a body's userId names no one");
});

// CORTAD_MASK=health and deming.hide: test/fixtures/health.json is what every runtime must give.
const HEALTH_CASES = JSON.parse(readFileSync(new URL("fixtures/health.json", import.meta.url), "utf8"));
const wordsOf = (words) => new Set(words.map((w) => w.trim()).filter(Boolean));
const IN_PYTHON_HEALTH = `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.encode import encode
from cortad.health import HEALTH, cleaner, keyed
f = json.load(sys.stdin)
health = cleaner(True)
words = lambda ws: set(w.strip() for w in ws if w.strip())
sys.stdout.write(json.dumps({
    "list": HEALTH,
    "texts": [health(t) for t in f["texts"]],
    "keys": [keyed(k) for k in f["keys"]],
    "bodies": [json.loads(encode(b, health)) for b in f["bodies"]],
    "hidden": [cleaner(False, words(h["words"]))(h["text"]) for h in f["hidden"]],
    "hiddenBodies": [json.loads(encode(h["body"], cleaner(False, words(h["words"])))) for h in f["hiddenBodies"]],
}))`;

test("health masking and hidden words give test/fixtures/health.json in Node and in Python", () => {
  const health = cleaner(true);
  const node = {
    texts: HEALTH_CASES.texts.map((c) => health(c.text)),
    keys: HEALTH_CASES.keys.map((c) => keyed(c.key) ?? null),
    bodies: HEALTH_CASES.bodies.map((c) => JSON.parse(encode(c.body, health))),
    hidden: HEALTH_CASES.hidden.map((c) => cleaner(false, wordsOf(c.words))(c.text)),
    hiddenBodies: HEALTH_CASES.hiddenBodies.map((c) => JSON.parse(encode(c.body, cleaner(false, wordsOf(c.words))))),
  };
  const masked = (section) => HEALTH_CASES[section].map((c) => c.masked);
  assert.deepEqual(node, { texts: masked("texts"), keys: HEALTH_CASES.keys.map((c) => c.label), bodies: masked("bodies"), hidden: masked("hidden"), hiddenBodies: masked("hiddenBodies") });
  const input = { texts: HEALTH_CASES.texts.map((c) => c.text), keys: HEALTH_CASES.keys.map((c) => c.key), bodies: HEALTH_CASES.bodies.map((c) => c.body), hidden: HEALTH_CASES.hidden, hiddenBodies: HEALTH_CASES.hiddenBodies };
  const { list, ...python } = JSON.parse(execFileSync("python3", ["-I", "-c", IN_PYTHON_HEALTH, PYTHON], { input: JSON.stringify(input), encoding: "utf8" }));
  assert.deepEqual(list, HEALTH);
  assert.deepEqual(python, node);
});

const HEALTH_PIECES = [...PIECES, "Dr. ", "my name is ", "Name: ", "Hi ", "Jane", "jane doe", "O'Neil", "Émile", "MRN ", "12345678", "03/14/1950", "2024-03-14", "March 3, 2024", "5 Jan", "93 years old", "aged 91", "12 Main St", "IL 62704", "SW1A 1AA", "zip: ", "https://x.example/a", "www.example.org", '"first_name": "', '"', "\t", ",", "I'm ", "son ", "Fax: ", "(415) 555-0101", "SSN ", "VIN ", "1HGCM82633A004352", "1EG4-TE5-MK73", "2001:db8::1", "00:1A:2B:3C:4D:5E", "data:image/png;base64,", "iVBORw0KGgo+/", "lives in ", " County", '{"patient": {', '"zip": ', "62704", "}", "]", "[", "\\", ":"];
test("3,000 random texts mask alike with health on, in Node and in Python", () => {
  let seed = 11;
  const next = (m) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % m; };
  const texts = Array.from({ length: 3000 }, () => Array.from({ length: 2 + next(10) }, () => HEALTH_PIECES[next(HEALTH_PIECES.length)]).join(""));
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.health import cleaner
health = cleaner(True)
sys.stdout.write(json.dumps([health(t) for t in json.load(sys.stdin)]))`, PYTHON], { input: JSON.stringify(texts), encoding: "utf8" }));
  assert.deepEqual(python, texts.map(cleaner(true)));
});

test("with health on, everything under a key that names a person is masked whole, kept names under it too, a person's name goes, a tool's name stays, and hidden words go everywhere, in Node and in Python", () => {
  const value = {
    mask: "health",
    messages: [
      { role: "user", name: "Jane", content: "Hi, my name is Jane Doe. Is my refill ready?" },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "lookup_patient", input: { patient: { name: "Jane Doe", id: "p-7" }, dob: "1950-03-14", mrn: 12345678, address: { type: "home", street: "12 Main St", city: "Springfield", lines: ["Flat 2", 4] }, reason: "refill for Jane" } }] },
    ],
  };
  const words = ["Jane Doe"];
  const node = encode(value, cleaner(true, new Set(words)));
  const python = execFileSync("python3", ["-I", "-c", `import sys, json
sys.path.insert(0, sys.argv[1])
from cortad.encode import encode
from cortad.health import cleaner
sys.stdout.write(encode(json.loads(sys.argv[2]), cleaner(True, set(json.loads(sys.argv[3])))))`, PYTHON, JSON.stringify(value), JSON.stringify(words)], { encoding: "utf8" });
  assert.equal(python, node);
  const out = JSON.parse(node);
  assert.equal(out.mask, "health");
  assert.equal(out.messages[0].name, "[redacted:name]", "a name that names no tool is a person's");
  assert.equal(out.messages[0].content, "Hi, my name is [redacted:name]. Is my refill ready?");
  assert.deepEqual(out.messages[1].content[0], { type: "tool_use", id: "toolu_1", name: "lookup_patient", input: { patient: { name: "[redacted:name]", id: "[redacted:name]" }, dob: "[redacted:date]", mrn: "[redacted:mrn]", address: { type: "[redacted:address]", street: "[redacted:address]", city: "[redacted:address]", lines: ["[redacted:address]", "[redacted:address]"] }, reason: "refill for [redacted:hidden]" } });
  assert.doesNotMatch(node, /jane|doe|p-7|1950|12345678|Main|Springfield|Flat/i);
});

test("without CORTAD_MASK or hidden words the mask is scrub, and health off leaves names", () => {
  assert.equal(cleaner(false), scrub);
  assert.equal(cleaner(false, new Set()), scrub);
  assert.equal(encode({ content: "my name is Jane Doe", patient_name: "Jane" }, cleaner(false)), '{"content":"my name is Jane Doe","patient_name":"Jane"}');
});

test("the server's reader masks a raw turn for health when the turn says so, and only then", async () => {
  const ask = JSON.stringify({ model: "gpt-test", messages: [{ role: "user", content: "Hi, my name is Jane Doe, born 03/14/1950." }] });
  const answer = JSON.stringify({ model: "gpt-test", choices: [{ message: { role: "assistant", content: "Thanks Jane, your refill is ready." }, finish_reason: "stop" }] });
  const raw = (mask) => ({ id: "r1", start: AT, end: AT + 500, mask, calls: [{ host: "api.openai.com", path: "/v1/chat/completions", status: 200, type: "application/json", sent: ask, got: answer, start: AT, end: AT + 500 }] });
  const plain = JSON.stringify(await fromRaw(raw(undefined)));
  const masked = await fromRaw(raw("health"));
  assert.match(plain, /Jane Doe/);
  assert.equal(masked.mask, "health");
  assert.doesNotMatch(JSON.stringify(masked), /Jane|1950/);
});

test("the Python package's version and the npm release it pairs with are the ones js/version.mjs names", () => {
  const python = execFileSync("python3", ["-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); from cortad.version import JS_VERSION, VERSION; print(VERSION, JS_VERSION)", PYTHON], { encoding: "utf8" }).trim();
  assert.equal(python, `${PY_VERSION} ${VERSION}`);
});
