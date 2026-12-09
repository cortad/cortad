import axios from "axios";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { KEY, fake } from "./fake.mjs";

// An AWS Lambda handler behind API Gateway: a turn per invocation with the conversation and person
// from the event and what the caller received, already sent when the handler returns.

let server, deming;
const digest = (id) => createHash("sha256").update(`cortad:user:${id}`).digest("hex");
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
  const event = { version: "2.0", rawPath: "/chats/lambda-chat-1", headers: { Authorization: jwt("u_lambda") }, body: JSON.stringify({ message: "Is my claim open?" }), isBase64Encoded: false };
  const before = server.batches.length;
  const out = await handler(event, { getRemainingTimeInMillis: () => 3000 });
  assert.equal(out.statusCode, 200, "the caller gets the handler's own answer");
  const turns = server.batches.slice(before).flatMap((b) => b.body.turns ?? []);
  assert.equal(turns.length, 1, "already sent when the handler returned");
  const [t] = turns;
  assert.equal(t.conversation, "lambda-chat-1");
  assert.equal(t.user, digest("u_lambda"));
  assert.equal(t.input, "Is my claim open?");
  assert.equal(t.delivered.text, "Your claim is open.");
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
