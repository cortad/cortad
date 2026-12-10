import { serve } from "@hono/node-server";
import axios from "axios";
import compression from "compression";
import express from "express";
import Fastify from "fastify";
import { Hono } from "hono";
import Koa from "koa";
import bodyParser from "koa-bodyparser";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// Which conversation, read from what each framework already parsed or the request already carries:
// Fastify, Koa, Hono and plain node:http, none of which leave a parsed body on req. A person is named
// by the app, or by the header its own gateway sets, which this app names in CORTAD_USER_HEADER; what
// a client sends otherwise names no one.

let server, deming, M;
const digest = (id) => idDigest("user", id);
const jwt = (claims) => `${btoa(JSON.stringify({ alg: "none" }))}.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.sig`;
const ask = () => axios.post(`${M}/openai/v1/chat/completions`, { model: "gpt-test", messages: [{ role: "user", content: "Is my claim open?" }] });
const servers = [];

before(async () => {
  server = await fake();
  M = server.origin;
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  process.env.CORTAD_USER_HEADER = "X-Forwarded-User";
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
});
after(async () => { for (const s of servers) await s.close?.(); await server.close(); });

async function turnFor(port, body, headers = {}) {
  const seen = new Set(server.batches.flatMap((b) => (b.body.turns ?? []).map((t) => t.id)));
  await fetch(`http://127.0.0.1:${port}/chat`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }).then((r) => r.text());
  await new Promise((r) => setTimeout(r, 30));
  await deming.flush();
  return server.batches.flatMap((b) => b.body.turns ?? []).find((t) => !seen.has(t.id));
}

test("Fastify: the conversation from the body it parsed; a bearer token's unverified subject names no one", async () => {
  const f = Fastify();
  f.post("/chat", async (req) => { await ask(); return { ok: req.body.sessionId }; });
  await f.listen({ port: 0, host: "127.0.0.1" });
  servers.push(f);
  const t = await turnFor(f.server.address().port, { sessionId: "fast-1", message: "hi" }, { authorization: `Bearer ${jwt({ sub: "u_f" })}` });
  assert.equal(t.conversation, idDigest("conversation", "fast-1"));
  assert.equal(t.conversation_source, "request");
  assert.equal(t.user, undefined);
});

test("Koa: the Vercel AI SDK's chat id beside its messages, the person the app names once its own check passed", async () => {
  const k = new Koa();
  k.use(bodyParser());
  k.use(async (c) => { deming.identify("user_clerk"); await ask(); c.body = { ok: true }; });
  const s = k.listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  servers.push(s);
  const t = await turnFor(s.address().port, { id: "chat-k", messages: [{ role: "user", content: "hi" }] }, { cookie: `theme=dark; __session=${jwt({ sub: "user_clerk" })}` });
  assert.equal(t.conversation, idDigest("conversation", "chat-k"));
  assert.equal(t.user, digest("user_clerk"));
  assert.equal(t.user_source, "app");
});

test("Hono on Node: the body read through Web streams; an opaque session cookie names no one", async () => {
  const h = new Hono();
  h.post("/chat", async (c) => { await c.req.json(); await ask(); return c.json({ ok: true }); });
  const s = await new Promise((r) => { const srv = serve({ fetch: h.fetch, port: 0, hostname: "127.0.0.1" }, () => r(srv)); });
  servers.push(s);
  const t = await turnFor(s.address().port, { chatId: "hono-3", message: "hi" }, { cookie: "authjs.session-token=opaque-session-value-123" });
  assert.equal(t.conversation, idDigest("conversation", "hono-3"));
  assert.equal(t.user, undefined);
  assert.equal(t.user_source, undefined);
});

test("plain node:http: a conversation id in the path; a userId in the body names no one", async () => {
  const s = createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", async () => { await ask(); res.end("ok"); }); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  const port = s.address().port;
  const seen = new Set(server.batches.flatMap((b) => (b.body.turns ?? []).map((t) => t.id)));
  await fetch(`http://127.0.0.1:${port}/api/conversations/conv-plain-9/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: "u_plain", text: "hi" }) }).then((r) => r.text());
  await new Promise((r) => setTimeout(r, 30));
  await deming.flush();
  const t = server.batches.flatMap((b) => b.body.turns ?? []).find((x) => !seen.has(x.id));
  assert.equal(t.conversation, idDigest("conversation", "conv-plain-9"));
  assert.equal(t.user, undefined);
  assert.equal(t.user_source, undefined);
});

test("the header the app names in CORTAD_USER_HEADER names the person; a user its own sign-in verified comes first", async () => {
  const s = createServer((req, res) => {
    if (req.url === "/signed-in") req.user = { id: "u_verified" };
    req.resume();
    req.on("end", async () => { await ask(); res.end("ok"); });
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  const port = s.address().port;
  const turns = [];
  for (const path of ["/gateway", "/signed-in"]) {
    const seen = new Set(server.batches.flatMap((b) => (b.body.turns ?? []).map((t) => t.id)));
    await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "x-forwarded-user": "u_gateway", "x-user-id": "u_other" }, body: "{}" }).then((r) => r.text());
    await new Promise((r) => setTimeout(r, 30));
    await deming.flush();
    turns.push(server.batches.flatMap((b) => b.body.turns ?? []).find((x) => !seen.has(x.id)));
  }
  assert.deepEqual(turns.map((t) => [t.user, t.user_source]), [[digest("u_gateway"), "header"], [digest("u_verified"), "request"]]);
});

test("the header the app names in CORTAD_USER_HEADER sent twice names no one", async () => {
  const s = createServer((req, res) => { req.resume(); req.on("end", async () => { await ask(); res.end("ok"); }); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  const seen = new Set(server.batches.flatMap((b) => (b.body.turns ?? []).map((t) => t.id)));
  // An array goes out as one header line per value, as a gateway that appends sends it.
  await new Promise((resolve, reject) => {
    const headers = { "x-forwarded-user": ["client-user", "gateway-user"] };
    request({ host: "127.0.0.1", port: s.address().port, path: "/conversations/conv-twice-1", method: "POST", headers }, (res) => res.resume().on("end", resolve)).on("error", reject).end("{}");
  });
  await new Promise((r) => setTimeout(r, 30));
  await deming.flush();
  const t = server.batches.flatMap((b) => b.body.turns ?? []).find((x) => !seen.has(x.id));
  assert.equal(t.conversation, idDigest("conversation", "conv-twice-1"));
  assert.equal(t.user, undefined);
  assert.equal(t.user_source, undefined);
});

test("node:http server-sent events, headers given to writeHead before the model is called", async () => {
  const s = createServer((req, res) => {
    req.resume();
    req.on("end", async () => {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      const { data } = await ask();
      res.write(`data: ${JSON.stringify({ text: data.choices[0].message.content })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  const t = await turnFor(s.address().port, { conversationId: "conv-sse-1" });
  assert.equal(t.conversation, idDigest("conversation", "conv-sse-1"));
  assert.equal(t.delivered?.text, "Your claim is open.");
});

test("Express behind compression: what the person received is read before it is compressed", async () => {
  const app = express();
  app.use(compression({ threshold: 0 }));
  app.use(express.json());
  app.post("/chat", async (req, res) => {
    res.setHeader("content-type", "text/event-stream");
    const { data } = await ask();
    for (const word of data.choices[0].message.content.split(/(?<= )/)) res.write(`data: ${JSON.stringify({ delta: word })}\n\n`);
    res.end();
  });
  const s = await new Promise((r) => { const h = app.listen(0, "127.0.0.1", () => r(h)); });
  servers.push(s);
  const t = await turnFor(s.address().port, { conversationId: "conv-gzip-1" }, { "accept-encoding": "gzip" });
  assert.equal(t.conversation, idDigest("conversation", "conv-gzip-1"));
  assert.equal(t.delivered?.text, "Your claim is open.");
});
