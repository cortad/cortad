import axios from "axios";
import got from "got";
import nodeFetch from "node-fetch";
import OpenAI from "openai";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createSecureServer } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// A provider as real ones are: TLS, offering HTTP/2 and HTTP/1.1. Whichever the client negotiates, each
// model call is one call, read once.

let server, deming, model, M;
const sessions = new Set();
const ANSWER = "Your claim is open.";
const messages = [{ role: "user", content: "Is my claim open?" }];

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "cortad-tls-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-days", "1", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  server = await fake();
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
  model = createSecureServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")), allowHTTP1: true }, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { stream } = JSON.parse(body || "{}");
      const base = { id: "c", object: "chat.completion", created: 1, model: `gpt-${req.httpVersion}` };
      if (!stream) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ...base, choices: [{ index: 0, message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 4 } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const content of ["Your claim ", "is open."]) res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: { content } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  model.on("session", (s) => sessions.add(s.on("close", () => sessions.delete(s))));
  model.on("connection", (c) => sessions.add(c.on("close", () => sessions.delete(c))));
  await new Promise((r) => model.listen(0, "127.0.0.1", r));
  M = `https://localhost:${model.address().port}`;
});
// Clients keep their connections (HTTP/2 sessions, keep-alive sockets) open: closed here, so the
// stand-in can stop.
after(async () => {
  for (const s of sessions) s.destroy();
  await new Promise((r) => model.close(r));
  await server.close();
});

const CLIENTS = {
  fetch: () => fetch(`${M}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "gpt", messages }) }).then((r) => r.json()),
  "openai, streamed": async () => { for await (const _ of await new OpenAI({ apiKey: "sk-test", baseURL: `${M}/v1`, maxRetries: 0 }).chat.completions.create({ model: "gpt", messages, stream: true })); },
  axios: () => axios.post(`${M}/v1/chat/completions`, { model: "gpt", messages }),
  got: () => got.post(`${M}/v1/chat/completions`, { json: { model: "gpt", messages }, https: { rejectUnauthorized: false } }).json(),
  "got over HTTP/2": () => got.post(`${M}/v1/chat/completions`, { json: { model: "gpt", messages }, http2: true, https: { rejectUnauthorized: false } }).json(),
  "node-fetch": () => nodeFetch(`${M}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "gpt", messages }) }).then((r) => r.json()),
};

for (const [name, call] of Object.entries(CLIENTS)) {
  test(`${name} over TLS: one call, read once`, async (t) => {
    const seen = new Set(server.batches.flatMap((b) => (b.body.turns ?? []).map((t) => t.id)));
    try {
      await deming.run(call, { conversation: `tls-${name}` });
    } catch (e) {
      // got's HTTP/2 mode (http2-wrapper) fails on Node 26 by itself, with or without Cortad.
      if (/does not match server undefined/.test(e?.message)) return t.skip("got's HTTP/2 mode does not run on this Node");
      throw e;
    }
    await new Promise((r) => setTimeout(r, 30));
    await deming.flush();
    const turn = server.batches.flatMap((b) => b.body.turns ?? []).find((t) => !seen.has(t.id) && t.conversation === idDigest("conversation", `tls-${name}`));
    assert.equal(turn?.calls.length, 1, JSON.stringify(turn?.calls.map((c) => c.model)));
    assert.equal(turn.calls[0].output[0].content, ANSWER);
  });
}
