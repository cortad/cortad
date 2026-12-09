// Bun and Deno, run as `bun test/runtimes.mjs` and `deno run -A test/runtimes.mjs`: a turn per request
// through node:http and through the runtime's own server (Bun.serve's fetch and routes, Deno.serve's
// forms), with the conversation and person from the request and what the person received; and a
// model called over node:http2. Exits 1 on the first wrong figure.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import http2 from "node:http2";
import { KEY, fake } from "./fake.mjs";

const api = await fake();
process.env.CORTAD_API_KEY = KEY;
process.env.CORTAD_URL = api.origin;
await import("../js/register.mjs");
const { deming } = await import("../js/deming.mjs");
const digest = (id) => createHash("sha256").update(`cortad:user:${id}`).digest("hex");
const jwt = (sub) => `Bearer ${btoa(JSON.stringify({ alg: "none" }))}.${btoa(JSON.stringify({ sub })).replace(/=+$/, "")}.sig`;
const ask = (who) => fetch(`${api.origin}/openai/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "gpt-test", messages: [{ role: "user", content: `question from ${who}` }] }) }).then((r) => r.json());
const answer = async (who) => { const r = await ask(who); return new Response(JSON.stringify({ answer: r.choices[0].message.content }), { headers: { "content-type": "application/json" } }); };
const servers = [];
const cases = [];

const node = http.createServer(async (req, res) => { await ask("node-http"); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ answer: "Your claim is open." })); });
await new Promise((r) => node.listen(0, "127.0.0.1", r));
servers.push(() => node.close());
cases.push(["node-http", node.address().port, "/chat/conv-node-1", "conv-node-1"]);

if (globalThis.Bun) {
  const a = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => answer("bun-fetch") });
  const b = Bun.serve({ port: 0, hostname: "127.0.0.1", routes: { "/api/chat": { POST: () => answer("bun-routes") } }, fetch: () => new Response("not found", { status: 404 }) });
  servers.push(() => a.stop(), () => b.stop());
  cases.push(["bun-fetch", a.port, "/chat/conv-bun-1", "conv-bun-1"], ["bun-routes", b.port, "/api/chat", "chat-bun-2"]);
}
if (globalThis.Deno) {
  const a = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, () => answer("deno-options"));
  const b = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {}, handler: () => answer("deno-handler") });
  servers.push(() => a.shutdown(), () => b.shutdown());
  cases.push(["deno-options", a.addr.port, "/chat/conv-deno-1", "conv-deno-1"], ["deno-handler", b.addr.port, "/api/chat", "chat-deno-2"]);
}

// A model answering over HTTP/2, called inside a turn of its own.
const h2 = http2.createServer();
h2.on("stream", (stream) => {
  stream.resume();
  stream.on("end", () => {
    stream.respond({ ":status": 200, "content-type": "application/json" });
    stream.end(JSON.stringify({ model: "gpt-h2", choices: [{ message: { role: "assistant", content: "Your claim is open." }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 4 } }));
  });
});
await new Promise((r) => h2.listen(0, "127.0.0.1", r));
servers.push(() => h2.close());
const session = http2.connect(`http://127.0.0.1:${h2.address().port}`);
await deming.run(() => new Promise((resolve, reject) => {
  const s = session.request({ ":method": "POST", ":path": "/v1/chat/completions", "content-type": "application/json" });
  s.on("error", reject).resume().on("end", resolve);
  s.end(JSON.stringify({ model: "gpt-h2", messages: [{ role: "user", content: "question over http2" }] }));
}), { conversation: "over-http2" });
session.close();

for (const [who, port, path, conversation] of cases) {
  const body = path === "/api/chat" ? { id: conversation, messages: [{ role: "user", content: "hi" }] } : { text: "hi" };
  await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: jwt(`u_${who}`) }, body: JSON.stringify(body) }).then((r) => r.text());
}
await new Promise((r) => setTimeout(r, 150));
await deming.flush();
const turns = api.batches.filter((b) => b.url.startsWith("/api/v1/turns")).flatMap((b) => b.body.turns);
for (const [who, , , conversation] of cases) {
  const t = turns.find((x) => x.calls?.[0]?.messages?.[0]?.content === `question from ${who}`);
  assert.ok(t, `${who}: a turn arrived`);
  assert.equal(t.conversation, conversation, `${who}: the conversation`);
  assert.equal(t.user, digest(`u_${who}`), `${who}: the person`);
  if (who !== "node-http") assert.equal(t.delivered?.text, "Your claim is open.", `${who}: what the person received`);
}
const overH2 = turns.find((t) => t.conversation === "over-http2");
assert.equal(overH2?.calls?.[0]?.output?.[0]?.content, "Your claim is open.", "a model called over HTTP/2");
console.log(`${globalThis.Bun ? `bun ${Bun.version}` : globalThis.Deno ? `deno ${Deno.version.deno}` : `node ${process.version}`}: ${cases.length} servers and HTTP/2, every turn right`);
for (const stop of servers) await stop();
await api.close();
process.exit(0);
