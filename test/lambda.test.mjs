import axios from "axios";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// An AWS Lambda handler behind API Gateway: a turn per invocation with the conversation from the event,
// the person its authorizer verified, and what the caller received, already sent when the handler
// returns.

let server, deming;
const digest = (id) => idDigest("user", id);
const jwt = (sub) => `Bearer ${btoa(JSON.stringify({ alg: "none" }))}.${btoa(JSON.stringify({ sub })).replace(/=+$/, "")}.sig`;

before(async () => {
  server = await fake();
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
});
after(() => server.close());

test("each invocation is a turn, sent before the handler returns", async () => {
  const handler = deming.lambda(async (event) => {
    const { message } = JSON.parse(event.body);
    const { data } = await axios.post(`${server.origin}/openai/v1/chat/completions`, { model: "gpt-test", messages: [{ role: "user", content: message }] });
    return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answer: data.choices[0].message.content }) };
  });
  const event = {
    version: "2.0", rawPath: "/chats/lambda-chat-1", headers: { Authorization: jwt("u_someone_else"), "Content-Language": "x-cortad-01938f2a-7b3c7d4e-9f001234-56789abc", "Sec-Fetch-Site": "same-site" },
    requestContext: { authorizer: { jwt: { claims: { sub: "u_lambda" } } } }, body: JSON.stringify({ message: "Is my claim open?" }), isBase64Encoded: false,
  };
  const before = server.batches.length;
  const out = await handler(event, { getRemainingTimeInMillis: () => 3000 });
  assert.equal(out.statusCode, 200, "the caller gets the handler's own answer");
  const turns = server.batches.slice(before).flatMap((b) => b.body.turns ?? []);
  assert.equal(turns.length, 1, "already sent when the handler returned");
  const [t] = turns;
  assert.equal(t.conversation, idDigest("conversation", "lambda-chat-1"));
  assert.equal(t.user, digest("u_lambda"));
  assert.equal(t.user_source, "request");
  assert.equal(t.input, "Is my claim open?");
  assert.equal(t.delivered.text, "Your claim is open.");
  assert.equal(t.visit, "01938f2a-7b3c-7d4e-9f00-123456789abc", "the page tag's visit, carried from another host");
});

test("a handler that throws still sends its turn, and the error reaches the caller", async () => {
  const handler = deming.lambda(async () => {
    await axios.post(`${server.origin}/openai/v1/chat/completions`, { model: "gpt-test", messages: [{ role: "user", content: "q" }] });
    throw new Error("downstream failed");
  });
  const before = server.batches.length;
  await assert.rejects(handler({ rawPath: "/x", headers: {} }, { getRemainingTimeInMillis: () => 3000 }), /downstream failed/);
  const [t] = server.batches.slice(before).flatMap((b) => b.body.turns ?? []);
  assert.equal(t.error.message, "downstream failed");
});

test("a Lambda authorizer's principal is the person; a request without one is anonymous", async () => {
  const handler = deming.lambda(async () => {
    await axios.post(`${server.origin}/openai/v1/chat/completions`, { model: "gpt-test", messages: [{ role: "user", content: "q" }] });
    return { statusCode: 200, body: "ok" };
  });
  const before = server.batches.length;
  await handler({ rawPath: "/x", headers: {}, requestContext: { authorizer: { principalId: "u_principal" } } }, { getRemainingTimeInMillis: () => 3000 });
  await handler({ rawPath: "/x", headers: { authorization: jwt("u_claimed") }, body: JSON.stringify({ userId: "u_body" }) }, { getRemainingTimeInMillis: () => 3000 });
  const [named, anonymous] = server.batches.slice(before).flatMap((b) => b.body.turns ?? []);
  assert.equal(named.user, digest("u_principal"));
  assert.equal(anonymous.user, undefined);
});

test("deming.handler: a Worker's request is a turn, with the person the app names, the conversation and the answer it gave", async () => {
  const { deming } = await import("../js/deming.mjs");
  const waited = [];
  const worker = deming.handler({
    async fetch(request) {
      deming.identify("u_worker");
      const { message } = await request.json();
      const r = await fetch(`${server.origin}/openai/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "gpt-test", messages: [{ role: "user", content: message }] }) });
      const answer = (await r.json()).choices[0].message.content;
      return new Response(JSON.stringify({ answer }), { headers: { "content-type": "application/json" } });
    },
  });
  const request = new Request("https://app.example/api/chat", { method: "POST", headers: { "content-type": "application/json", authorization: jwt("u_someone_else"), "x-cortad-visit": "01938f2a-7b3c-7d4e-9f00-123456789abc" }, body: JSON.stringify({ conversationId: "conv-worker-1", message: "Is my claim open?" }) });
  await (await worker.fetch(request, {}, { waitUntil: (p) => waited.push(p) })).text();
  await Promise.all(waited);
  await new Promise((r) => setTimeout(r, 30));
  await deming.flush();
  const turn = server.batches.flatMap((b) => b.body.turns ?? []).find((t) => t.conversation === idDigest("conversation", "conv-worker-1"));
  assert.equal(turn.user, digest("u_worker"));
  assert.equal(turn.delivered.text, "Your claim is open.");
  assert.equal(turn.visit, "01938f2a-7b3c-7d4e-9f00-123456789abc", "the page tag's visit links the turn to its recording");
  assert.ok(waited.length > 0, "the send handed to waitUntil");
});
