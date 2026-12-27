// Run by cortad verify from the project's own .cortad/ folder, so every import below resolves to the
// project's installed packages. A stand-in model server and a stand-in Cortad answer on this machine;
// an incoming request calls each client library the project has, JSON and streamed; the turn Cortad
// would receive is checked call by call. Prints one JSON line. Nothing leaves this machine.

import { createServer } from "node:http";
import { createServer as createH2Server } from "node:http2";
import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";

const ANSWER = "Deming is listening.";
const turns = [];
const json = (res, body) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const sse = (res, events, named) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`${named ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`);
  res.end(named ? "" : "data: [DONE]\n\n");
};

const stand = createServer((req, res) => {
  const parts = [];
  req.on("data", (d) => parts.push(d));
  req.on("end", () => {
    const raw = Buffer.concat(parts);
    const body = raw.length ? JSON.parse(req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw) : {};
    const model = body.model ?? decodeURIComponent(req.url.match(/models\/([^:]+)/)?.[1] ?? "");
    if (req.url.startsWith("/api/v1/turns")) { turns.push(...(body.turns ?? [])); return json(res, {}); }
    if (req.url.includes("/chat/completions")) {
      const base = { id: "c", object: "chat.completion", created: 1, model };
      if (!body.stream) return json(res, { ...base, choices: [{ index: 0, message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 4 } });
      return sse(res, [{ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: ANSWER }, finish_reason: null }] }, { ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]);
    }
    if (req.url.includes("/v1/messages")) {
      const message = { id: "m", type: "message", role: "assistant", model, content: [{ type: "text", text: ANSWER }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 4 } };
      if (!body.stream) return json(res, message);
      return sse(res, [{ type: "message_start", message: { ...message, content: [] } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ANSWER } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }, { type: "message_stop" }], true);
    }
    if (req.url.includes(":generateContent")) return json(res, { candidates: [{ content: { role: "model", parts: [{ text: ANSWER }] }, finishReason: "STOP" }], modelVersion: model, usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4 } });
    res.writeHead(404).end();
  });
});
await new Promise((r) => stand.listen(0, "127.0.0.1", r));
const S = `http://127.0.0.1:${stand.address().port}`;

// Gemini and Vertex over gRPC answer the same words, in each API's own protobuf numbering.
const varint = (v) => { const out = []; for (; v > 127; v >>>= 7) out.push((v & 127) | 128); out.push(v); return Buffer.from(out); };
const field = (n, bytes) => Buffer.concat([varint((n << 3) | 2), varint(bytes.length), bytes]);
const said = Buffer.from(ANSWER);
const GRPC_ANSWER = { gemini: field(1, field(1, field(1, field(2, said)))), vertex: field(2, field(2, field(2, field(1, said)))) };
const grpcStand = createH2Server();
grpcStand.on("stream", (stream, headers) => {
  stream.resume();
  stream.on("end", () => {
    const answer = GRPC_ANSWER[headers[":path"].includes(".aiplatform.") ? "vertex" : "gemini"];
    const head = Buffer.alloc(5);
    head.writeUInt32BE(answer.length, 1);
    stream.respond({ ":status": 200, "content-type": "application/grpc" }, { waitForTrailers: true });
    stream.on("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0" }));
    stream.end(Buffer.concat([head, answer]));
  });
});
await new Promise((r) => grpcStand.listen(0, "127.0.0.1", r));
// Google's gRPC clients take insecure credentials from their own google-gax, wherever it is installed.
const grpcOptions = (pkg) => ({ apiEndpoint: "127.0.0.1", port: grpcStand.address().port, sslCreds: createRequire(import.meta.resolve(pkg))("google-gax").grpc.credentials.createInsecure() });
const contents = [{ role: "user", parts: [{ text: "Is Deming listening?" }] }];
process.env.CORTAD_URL = S;
process.env.CORTAD_API_KEY = "ct_ing_selftest0000000000000000000000";
delete process.env.CORTAD_DISABLED;

const out = { register: false, libraries: [] };
const load = async (name) => { try { return await import(name); } catch { return null; } };
try { await import("cortad/register"); out.register = true; } catch (e) { out.registerError = e?.code ?? e?.message; }
const { deming } = (await load("cortad")) ?? {};
const messages = [{ role: "user", content: "Is Deming listening?" }];
const chatUrl = `${S}/v1/chat/completions`;
const chatBody = (model, stream = false) => JSON.stringify({ model, messages, stream });

// Each library, the model name its call is found by, and one call through it.
const CLIENTS = [
  ["fetch", "selftest-fetch", async (m, model) => (await fetch(chatUrl, { method: "POST", headers: { "content-type": "application/json" }, body: chatBody(model) })).json()],
  ["openai", "selftest-openai", async (m, model) => { const c = new m.default({ apiKey: "sk-selftest", baseURL: `${S}/v1`, maxRetries: 0 }); for await (const _ of await c.chat.completions.create({ model, messages, stream: true })); }],
  ["@anthropic-ai/sdk", "selftest-anthropic", async (m, model) => { const c = new m.default({ apiKey: "sk-ant-selftest", baseURL: S, maxRetries: 0 }); for await (const _ of await c.messages.create({ model, max_tokens: 16, messages, stream: true })); }],
  ["groq-sdk", "selftest-groq", async (m, model) => new m.default({ apiKey: "gsk_selftest", baseURL: S, maxRetries: 0 }).chat.completions.create({ model, messages })],
  ["@google/genai", "selftest-google", async (m, model) => new m.GoogleGenAI({ apiKey: "selftest", httpOptions: { baseUrl: S } }).models.generateContent({ model, contents: "Is Deming listening?" })],
  ["@google-ai/generativelanguage", "selftest-generativelanguage", async (m, model) => { const c = new (m.v1beta ?? m.default.v1beta).GenerativeServiceClient(grpcOptions("@google-ai/generativelanguage")); await c.generateContent({ model, contents }); await c.close(); }],
  ["@google-cloud/aiplatform", "selftest-aiplatform", async (m, model) => { const c = new (m.v1 ?? m.default.v1).PredictionServiceClient(grpcOptions("@google-cloud/aiplatform")); await c.generateContent({ model, contents }); await c.close(); }],
  ["axios", "selftest-axios", async (m, model) => m.default.post(chatUrl, { model, messages })],
  ["got", "selftest-got", async (m, model) => m.default.post(chatUrl, { json: { model, messages } }).json()],
  ["node-fetch", "selftest-node-fetch", async (m, model) => (await m.default(chatUrl, { method: "POST", headers: { "content-type": "application/json" }, body: chatBody(model) })).json()],
];

const present = [];
for (const [name, model, call] of CLIENTS) {
  const m = name === "fetch" ? {} : await load(name);
  if (m) present.push([name, model, call, m]);
}

const app = createServer(async (req, res) => {
  for (const [name, model, call, m] of present) {
    try { await call(m, model); } catch (e) { out.libraries.push({ name, ok: false, why: e?.message ?? String(e) }); }
  }
  res.setHeader("content-type", "text/event-stream");
  res.end(`data: ${JSON.stringify({ content: ANSWER })}\n\n`);
});
await new Promise((r) => app.listen(0, "127.0.0.1", r));
await (await fetch(`http://127.0.0.1:${app.address().port}/chat`, { method: "POST" })).text();
await new Promise((r) => setTimeout(r, 100));
await deming?.flush?.();

const turn = turns.find((t) => t.calls?.length);
for (const [name, model] of present) {
  if (out.libraries.some((l) => l.name === name)) continue;
  const call = turn?.calls.find((c) => c.model === model);
  out.libraries.push({ name, ok: Boolean(call && JSON.stringify(call.output).includes(ANSWER)) });
}
out.turn = Boolean(turn);
out.delivered = turn?.delivered?.text === ANSWER;
process.stdout.write(`${JSON.stringify(out)}\n`);
app.close();
stand.close();
grpcStand.close();
process.exit(0);
