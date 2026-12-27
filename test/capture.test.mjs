import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import axios from "axios";
import express from "express";
import got from "got";
import Groq from "groq-sdk";
import nodeFetch from "node-fetch";
import OpenAI from "openai";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// The register line alone, with no begin, end or wrap: each request the app answers is a turn, every
// model call it makes is in it, whichever client made the call, and the turn says who asked, in which
// conversation, and what they received.

let server, app, base, deming, M;
const digest = (id) => idDigest("user", id);
const token = (claims) => `Bearer ${btoa(JSON.stringify({ alg: "none" }))}.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.sig`;
const chat = (model, content, extra = {}) => ({ model, messages: [{ role: "system", content: "You are the claims assistant." }, { role: "user", content }], ...extra });

before(async () => {
  server = await fake();
  M = server.origin;
  process.env.CORTAD_URL = server.origin;
  await import("../js/register.mjs");
  process.env.CORTAD_API_KEY = KEY; // after the register line, as a .env loaded later would
  ({ deming } = await import("../js/deming.mjs"));
  const routes = express();
  routes.use(express.json());
  // The app's own sign-in, as Passport leaves it: the session it checked names the user on req.
  const signedIn = (req, _res, next) => { req.user = { id: "u_7", email: "jo@example.com" }; next(); };
  routes.post("/chat/:chatId", signedIn, async (req, res) => {
    await axios.post(`${M}/openai/v1/chat/completions`, { model: "gpt-title", messages: [{ role: "user", content: "Name this chat." }] });
    await fetch(`${M}/healthz`);
    const openai = new OpenAI({ apiKey: "sk-test", baseURL: `${M}/openai/v1`, maxRetries: 0 });
    const stream = await openai.chat.completions.create({ ...chat("gpt-test", req.body.message), stream: true });
    res.setHeader("content-type", "text/event-stream");
    let all = "";
    for await (const c of stream) {
      const t = c.choices[0]?.delta?.content ?? "";
      all += t;
      if (t) res.write(`data: ${JSON.stringify({ type: "chunk", content: t })}\n\n`);
    }
    res.end(`data: ${JSON.stringify({ type: "done", message: all })}\n\n`);
  });
  routes.post("/every", async (req, res) => {
    const o = `${M}/openai/v1/chat/completions`;
    await axios.post(o, chat("gpt-axios", "q"), { headers: { "x-fake-gzip": "1" } });
    await got.post(o, { json: chat("gpt-got", "q") }).json();
    await (await nodeFetch(o, { method: "POST", body: JSON.stringify(chat("gpt-node-fetch", "q")), headers: { "content-type": "application/json" } })).json();
    await (await fetch(o, { method: "POST", body: JSON.stringify(chat("gpt-fetch", "q")), headers: { "content-type": "application/json", "x-fake-gzip": "1" } })).json();
    await new Groq({ apiKey: "gsk-test", baseURL: M, maxRetries: 0 }).chat.completions.create(chat("llama-groq", "q"));
    await new Anthropic({ apiKey: "sk-ant-test", baseURL: `${M}/anthropic`, maxRetries: 0 }).messages.create({ model: "claude-test", max_tokens: 50, messages: [{ role: "user", content: "q" }], stream: false });
    const claude = await new Anthropic({ apiKey: "sk-ant-test", baseURL: `${M}/anthropic`, maxRetries: 0 }).messages.create({ model: "claude-test", max_tokens: 50, messages: [{ role: "user", content: "q" }], stream: true });
    for await (const _ of claude);
    const google = new GoogleGenAI({ apiKey: "g-test", httpOptions: { baseUrl: `${M}/google` } });
    await google.models.generateContent({ model: "gemini-test", contents: "q" });
    for await (const _ of await google.models.generateContentStream({ model: "gemini-test", contents: "q" }));
    res.json({ ok: true });
  });
  routes.post("/ask", async (req, res) => {
    const { data } = await axios.post(`${M}/openai/v1/chat/completions`, { model: "gpt-test", messages: req.body.history });
    res.json({ answer: data.choices[0].message.content });
  });
  routes.post("/named", async (req, res) => {
    deming.context({ user: "u_9", conversation: "k-1" });
    await axios.post(`${M}/openai/v1/chat/completions`, chat("gpt-test", "q"));
    res.json({ ok: true });
  });
  routes.post("/identified", async (req, res) => {
    deming.identify("member-42");
    await axios.post(`${M}/openai/v1/chat/completions`, chat("gpt-test", "q"));
    res.json({ ok: true });
  });
  routes.post("/later", async (req, res) => {
    res.status(202).json({ queued: true });
    await new Promise((r) => setTimeout(r, 20));
    await axios.post(`${M}/openai/v1/chat/completions`, chat("gpt-test", "Summarise the claim."));
  });
  routes.post("/retry", async (req, res) => {
    await new OpenAI({ apiKey: "sk-test", baseURL: `${M}/openai/v1`, maxRetries: 1 }).chat.completions.create(chat("boom", "q")).catch(() => {});
    res.status(502).json({ error: "the model failed" });
  });
  routes.post("/mail", async (req, res) => {
    await fetch(`${M}/api/v10/channels/1234/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "Your order shipped, Ana." }) });
    res.json({ sent: true, to: "ana@example.com" });
  });
  app = await new Promise((r) => { const s = routes.listen(0, "127.0.0.1", () => r(s)); });
  base = `http://127.0.0.1:${app.address().port}`;
});
after(async () => { app.close(); await server.close(); });

async function turnsAfter(run) {
  const seen = new Set(server.batches.flatMap((b) => (b.body.turns ?? []).map((t) => t.id)));
  await run();
  await new Promise((r) => setTimeout(r, 50));
  await deming.flush();
  return server.batches.flatMap((b) => b.body.turns ?? []).filter((t) => !seen.has(t.id));
}

const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("a request's model calls become one turn, with who asked, the conversation, the answering call and what they received", async () => {
  let received;
  const [turn, ...rest] = await turnsAfter(async () => { received = await (await post("/chat/c-123", { message: "Is my claim open? Reply to jo@example.com" }, { authorization: token({ sub: "u_someone_else" }), "x-cortad-visit": "01938f2a-7b3c-7d4e-9f00-123456789abc" })).text(); });
  assert.equal(rest.length, 0, "one turn for the request");
  assert.match(received, /Your claim is open\./, "the person got the answer as before");
  assert.equal(turn.conversation, idDigest("conversation", "c-123"));
  assert.equal(turn.conversation_source, "request");
  assert.equal(turn.user, digest("u_7"), "the user the app's sign-in verified, never the token's own claim");
  assert.equal(turn.user_source, "request");
  assert.equal(turn.calls.length, 2, "the title call and the answer");
  assert.equal(turn.primary, 1, "the answer is the call that read the conversation");
  assert.equal(turn.calls[1].messages[0].content, "You are the claims assistant.", "the app's instructions travel with the call");
  assert.equal(turn.input, "Is my claim open? Reply to [redacted:email]", "what the person said, masked before it left");
  assert.equal(turn.output, "Your claim is open.");
  assert.deepEqual(turn.delivered, { type: "text/event-stream", text: "Your claim is open." });
  assert.equal(turn.status, 200);
  assert.equal(turn.visit, "01938f2a-7b3c-7d4e-9f00-123456789abc", "the page tag's visit links the turn to its recording");
  assert.deepEqual(turn.spans.map((s) => [s.method, s.path, s.status]), [["GET", "/healthz", 404]], "the app's other requests are steps, timing and status only");
});

test("nothing a client sends names a person: a header, a body's userId, a bearer token's subject or a session cookie", async () => {
  const [turn] = await turnsAfter(() => post("/ask", { userId: "u_body", user: "u_named", history: [{ role: "user", content: "Is my claim open?" }] }, {
    "x-user-id": "u_header", authorization: token({ sub: "u_token" }), cookie: `connect.sid=s%3Aopaque-session-value; __session=${token({ sub: "u_clerk" }).slice(7)}`,
  }));
  assert.equal(turn.calls.length, 1);
  assert.equal(turn.user, undefined, "a turn with no verified person is anonymous");
  assert.equal(turn.user_source, undefined);
});

test("on another host of the site the visit comes in Content-Language, beside the app's own language, and the header still wins", async () => {
  const visit = "01937c4e-7b3c-7d4e-9f00-123456789abc";
  const language = "ar, x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc";
  const sameSite = (headers) => ({ "sec-fetch-site": "same-site", ...headers });
  const [carried] = await turnsAfter(() => post("/chat/c-1", { message: "hi" }, sameSite({ "content-language": language })));
  assert.equal(carried.visit, visit, "rebuilt from its four groups of 8");
  const [own] = await turnsAfter(() => post("/chat/c-5", { message: "hi" }, { "sec-fetch-site": "same-origin", "content-language": language }));
  assert.equal(own.visit, visit);
  const [crossSite] = await turnsAfter(() => post("/chat/c-6", { message: "hi" }, { "sec-fetch-site": "cross-site", "content-language": language }));
  assert.equal(crossSite.visit, undefined, "another site's page cannot attach a visit");
  const [unmarked] = await turnsAfter(() => post("/chat/c-7", { message: "hi" }, { "content-language": language, cookie: "cortad_visit=1111bbbb.w.p" }));
  assert.equal(unmarked.visit, "1111bbbb", "without Sec-Fetch-Site the cookie is read instead");
  const [old] = await turnsAfter(() => post("/chat/c-2", { message: "hi" }, sameSite({ "content-language": `x-cortad-${visit}` })));
  assert.equal(old.visit, undefined, "the visit as a uuid is no BCP 47 tag and is left alone");
  const [upper] = await turnsAfter(() => post("/chat/c-3", { message: "hi" }, sameSite({ "content-language": "x-cortad-01937C4E-7B3C7D4E-9F001234-56789ABC" })));
  assert.equal(upper.visit, undefined, "a language that is not a visit is left alone");
  const [both] = await turnsAfter(() => post("/chat/c-4", { message: "hi" }, sameSite({ "x-cortad-visit": visit, "content-language": "x-cortad-00000000-00000000-00000000-00000000", cookie: "cortad_visit=1111bbbb.w.p" })));
  assert.equal(both.visit, visit);
});

test("a request whose only call on a model's path is not a model call sends nothing", async () => {
  assert.deepEqual(await turnsAfter(() => post("/mail", {})), []);
});

test("every client is seen, its answer read whether whole, streamed or compressed", async () => {
  const [turn] = await turnsAfter(() => post("/every", {}));
  const seen = turn.calls.map((c) => [c.provider === "anthropic" || c.provider === "google" ? c.provider : "openai", c.model, JSON.stringify(c.output).includes("Your claim")]);
  // axios (compressed), got, node-fetch, fetch (compressed), Groq; Anthropic and Google whole and streamed.
  // The model named is the one the provider says answered.
  assert.deepEqual(seen, [
    ...Array(5).fill(["openai", "gpt-test", true]),
    ["anthropic", "claude-test", true], ["anthropic", "claude-test", true], ["google", "gemini-test", true], ["google", "gemini-test", true],
  ]);
  assert.deepEqual(turn.calls.slice(0, 4).map((c) => (c.prior ?? 0) + c.messages.length), [2, 2, 2, 2], "each client's request is read whole");
  assert.ok(turn.calls.every((c) => c.usage.output > 0), "usage is read from each answer");
});

test("turns the app never named join their conversation by what was said", async () => {
  const first = { role: "user", content: "Is my claim open?" };
  const [a] = await turnsAfter(() => post("/ask", { history: [first] }));
  const [b] = await turnsAfter(() => post("/ask", { history: [first, { role: "assistant", content: "Your claim is open." }, { role: "user", content: "Thanks, when will it close?" }] }));
  assert.equal(a.conversation_source, "inferred");
  assert.ok(a.answers.length > 0 && a.answers.every((d) => /^[0-9a-f]{32}$/.test(d)));
  assert.ok(b.links.includes(a.answers[0]), "the second turn names the first one's answer");
});

test("a call outside any request goes out alone and is joined the same way", async () => {
  const [turn] = await turnsAfter(() => axios.post(`${M}/openai/v1/chat/completions`, chat("gpt-test", "q")));
  assert.equal(turn.calls.length, 1);
  assert.equal(turn.conversation_source, "inferred");
  assert.ok(turn.answers.length > 0);
});

test("deming.identify alone names the person of the request being answered", async () => {
  const [named] = await turnsAfter(() => post("/identified", {}, { "x-user-id": "someone-else" }));
  assert.equal(named.user, digest("member-42"));
  assert.equal(named.user_source, "app");
});

test("deming.context names the person and conversation; deming.run gives a job its own turn", async () => {
  const [named] = await turnsAfter(() => post("/named", {}));
  assert.equal(named.user, digest("u_9"));
  assert.equal(named.user_source, "app");
  assert.equal(named.conversation, idDigest("conversation", "k-1"));
  const [job] = await turnsAfter(() => deming.run(() => axios.post(`${M}/openai/v1/chat/completions`, chat("gpt-test", "q")), { conversation: "job-1" }));
  assert.equal(job.conversation, idDigest("conversation", "job-1"));
  assert.equal(job.calls.length, 1);
});

test("an SDK's retries of a failed call are one call, and a failed answer marks the turn", async () => {
  const [turn] = await turnsAfter(() => post("/retry", {}));
  assert.equal(turn.calls.length, 1);
  assert.equal(turn.calls[0].retries, 1);
  assert.equal(turn.calls[0].error.status, 500);
  assert.equal(turn.status, 502);
});

test("an app that answers first and calls the model after still sends the turn, once the call has ended", async () => {
  const [turn] = await turnsAfter(async () => { await post("/later", {}); await new Promise((r) => setTimeout(r, 150)); });
  assert.equal(turn.status, 202);
  assert.equal(turn.calls.length, 1);
  assert.equal(turn.input, "Summarise the claim.");
});

test("fifty requests at once over shared keep-alive sockets: each turn holds its own calls and no other", async () => {
  const { Agent, request } = await import("node:http");
  const agent = new Agent({ keepAlive: true, maxSockets: 4 });
  const ids = Array.from({ length: 50 }, (_, i) => `conc-${i}`);
  const turns = await turnsAfter(() => Promise.all(ids.map((id) => new Promise((done) => {
    const body = JSON.stringify({ history: [{ role: "user", content: `question for ${id}` }] });
    const q = request(`${base}/ask`, { method: "POST", agent, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (r) => { r.resume(); r.on("end", done); });
    q.end(body);
  }))));
  agent.destroy();
  assert.equal(turns.length, 50);
  for (const t of turns) {
    assert.equal(t.calls.length, 1, "one call per turn");
    assert.match(t.input, /^question for conc-\d+$/);
  }
  assert.equal(new Set(turns.map((t) => t.input)).size, 50, "every request's turn holds its own question");
});
