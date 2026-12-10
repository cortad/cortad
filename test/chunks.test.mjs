import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// A streamed answer reads the same however the network cuts it. Each provider's stream is replayed
// whole, then in random pieces with a pause between them (a multi-byte character split across two
// pieces included), through fetch and through node:http; every replay must give the call the whole
// one gave.

const SEEDS = 8;
const messages = [{ role: "user", content: "Is my claim open?" }];
const CASES = [
  ["OpenAI chat", "/openai/v1/chat/completions", { model: "gpt-test", stream: true, messages }],
  ["OpenAI Responses", "/openai/v1/responses", { model: "gpt-test", stream: true, input: "Is my claim open?" }],
  ["Anthropic", "/anthropic/v1/messages", { model: "claude-test", max_tokens: 64, stream: true, messages }],
  ["Gemini", "/google/v1beta/models/gemini-test:streamGenerateContent?alt=sse", { contents: [{ role: "user", parts: [{ text: "Is my claim open?" }] }] }],
  ["Bedrock Converse", "/proto/model/m/converse-stream", { messages: [{ role: "user", content: [{ text: "Is my claim open?" }] }] }],
  ["Bedrock InvokeModel", "/proto/model/anthropic.claude-test/invoke-with-response-stream", { anthropic_version: "bedrock-2023-05-31", max_tokens: 64, messages }],
  ["Cohere v2", "/proto/v2/chat", { model: "command-test", stream: true, messages }],
  ["Cohere v1", "/proto/v1/chat", { model: "command-test", stream: true, message: "Is my claim open?" }],
  ["TGI", "/proto/generate_stream", { inputs: "Is my claim open?" }],
  ["Ollama", "/proto/api/generate", { model: "llama-test", prompt: "Is my claim open?" }],
];

// Deterministic randomness, so a failing split can be replayed.
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let server, deming, replayer, origin;
const bodies = new Map();
let replay;

before(async () => {
  server = await fake();
  for (const [name, path, body] of CASES) {
    const res = await fetch(server.origin + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const type = res.headers.get("content-type");
    let bytes = Buffer.from(await res.arrayBuffer());
    // Text streams answer in words that need several bytes each, so a cut can land inside one.
    if (!type.includes("eventstream")) bytes = Buffer.from(bytes.toString("utf8").replaceAll("is open.", "est ouverte, réglée ✓ 確認."));
    bodies.set(name, { type, bytes });
  }
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
  replayer = createServer((req, res) => {
    req.resume();
    req.on("end", async () => {
      const { type, bytes, cuts } = replay;
      res.writeHead(200, { "content-type": type });
      let at = 0;
      for (const cut of [...cuts, bytes.length]) {
        res.write(bytes.subarray(at, cut));
        at = cut;
        await new Promise((r) => setTimeout(r, 1));
      }
      res.end();
    });
  });
  await new Promise((r) => replayer.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${replayer.address().port}`;
});
after(async () => { replayer.close(); await server.close(); });

const CLIENTS = {
  fetch: async (url, body) => { await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body })).arrayBuffer(); },
  "node:http": (url, body) => new Promise((resolve, reject) => {
    const req = request(url, { method: "POST", headers: { "content-type": "application/json" } }, (res) => res.on("data", () => {}).on("end", resolve).on("error", reject));
    req.on("error", reject);
    req.end(body);
  }),
};

// Where a stream is cut: a few random places, and inside the first character that takes several bytes.
function cutsOf(bytes, seed) {
  const next = random(seed);
  const cuts = new Set(Array.from({ length: 1 + Math.floor(next() * 12) }, () => 1 + Math.floor(next() * (bytes.length - 1))));
  const wide = bytes.findIndex((b) => b >= 0xc0);
  if (wide >= 0) cuts.add(wide + 1);
  return [...cuts].sort((a, b) => a - b);
}

const seen = (call) => ({ model: call.model, output: call.output, usage: call.usage, finish: call.finish, error: call.error });

for (const [name, path, body] of CASES) {
  test(`${name}: the same call however its stream is cut`, async () => {
    const { type, bytes } = bodies.get(name);
    const runs = [];
    for (const [client, send] of Object.entries(CLIENTS)) {
      for (let seed = 0; seed <= SEEDS; seed++) {
        const conversation = `${name} ${client} ${seed}`;
        replay = { type, bytes, cuts: seed === 0 ? [] : cutsOf(bytes, seed) };
        await deming.run(() => send(origin + path, JSON.stringify(body)), { conversation });
        runs.push(conversation);
      }
    }
    await new Promise((r) => setTimeout(r, 30));
    await deming.flush();
    const turns = server.batches.flatMap((b) => b.body.turns ?? []);
    const callOf = (conversation) => turns.find((t) => t.conversation === idDigest("conversation", conversation))?.calls?.[0];
    const whole = callOf(runs[0]);
    const answer = type.includes("eventstream") ? "Your claim is open." : "est ouverte, réglée ✓ 確認.";
    assert.ok(JSON.stringify(whole?.output ?? null).includes(answer), `the whole replay gave ${JSON.stringify(whole)}`);
    for (const run of runs.slice(1)) assert.deepEqual(seen(callOf(run) ?? {}), seen(whole), run);
  });
}
