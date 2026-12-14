import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { apiOf } from "../js/capture/match.mjs";
import { readHttp } from "../js/capture/read.mjs";
import { fromRaw } from "../js/raw.mjs";

// Turns from the other runtimes carry each model call as the bytes that crossed the network. They
// must read exactly as this package reads its own: every provider, whole and streamed.

const sse = (events) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
const call = (path, host, sent, got, type = "application/json", status = 200) => ({ host, path, status, type, sent: JSON.stringify(sent), got: typeof got === "string" ? got : JSON.stringify(got), start: 1100, first: 1200, end: 1900 });
const turn = (calls, extra = {}) => ({ id: "t-raw", start: 1000, end: 2000, calls, ...extra });
const ask = [{ role: "user", content: "Is my claim open?" }];

test("an OpenAI chat stream reads as one answer with its usage", async () => {
  const got = sse([{ id: "c1", model: "gpt-test", choices: [{ index: 0, delta: { content: "Your claim " } }] }, { id: "c1", model: "gpt-test", choices: [{ index: 0, delta: { content: "is open." }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 5 } }]) + "data: [DONE]\n\n";
  const t = await fromRaw(turn([call("/v1/chat/completions", "api.openai.com", { model: "gpt-test", stream: true, messages: ask }, got, "text/event-stream")]));
  assert.equal(t.input, "Is my claim open?");
  assert.equal(t.output, "Your claim is open.");
  assert.deepEqual(t.calls[0].usage, { input: 12, output: 5 });
  assert.equal(t.calls[0].provider, "openai");
  assert.equal(t.calls[0].finish, "stop");
});

test("a tool loop over two calls gives the tool call its result", async () => {
  const tools = [{ type: "function", function: { name: "lookup_policy" } }];
  const first = call("/v1/chat/completions", "api.groq.com", { model: "m", tools, messages: ask }, { model: "m", choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup_policy", arguments: '{"id":"P-7"}' } }] }, finish_reason: "tool_calls" }] });
  const second = call("/v1/chat/completions", "api.groq.com", { model: "m", tools, messages: [...ask, { role: "assistant", tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup_policy", arguments: '{"id":"P-7"}' } }] }, { role: "tool", tool_call_id: "call_1", content: "open" }] }, { model: "m", choices: [{ message: { role: "assistant", content: "It is open." }, finish_reason: "stop" }] });
  const t = await fromRaw(turn([first, second]));
  assert.equal(t.tool_calls.length, 1);
  assert.equal(t.tool_calls[0].name, "lookup_policy");
  assert.equal(t.tool_calls[0].result, "open");
  assert.equal(t.calls[1].prior, 1);
  assert.equal(t.calls[0].provider, "groq");
});

test("Anthropic, Gemini and the Responses API stream as they do from this package", async () => {
  const anthropic = sse([{ type: "message_start", message: { id: "m", model: "claude-test", role: "assistant", content: [], usage: { input_tokens: 9 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Open." } }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }, { type: "message_stop" }]);
  const gemini = sse([{ candidates: [{ content: { role: "model", parts: [{ text: "Op" }] } }], modelVersion: "gemini-test" }, { candidates: [{ content: { role: "model", parts: [{ text: "en." }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 } }]);
  const responses = sse([{ type: "response.output_text.delta", delta: "Open." }, { type: "response.completed", response: { model: "gpt-test", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Open." }] }], usage: { input_tokens: 3, output_tokens: 1 } } }]);
  const cases = [
    [call("/v1/messages", "api.anthropic.com", { model: "claude-test", max_tokens: 50, stream: true, system: "Be brief.", messages: ask }, anthropic, "text/event-stream"), "claude-test", "Open."],
    [call("/v1beta/models/gemini-test:streamGenerateContent", "generativelanguage.googleapis.com", { contents: [{ role: "user", parts: [{ text: "Is my claim open?" }] }] }, gemini, "text/event-stream"), "gemini-test", "Open."],
    [call("/v1/responses", "api.openai.com", { model: "gpt-test", stream: true, input: "Is my claim open?" }, responses, "text/event-stream"), "gpt-test", "Open."],
  ];
  for (const [c, model, said] of cases) {
    const t = await fromRaw(turn([c]));
    assert.equal(t.calls[0].model, model, c.path);
    assert.match(JSON.stringify(t.calls[0].output), new RegExp(said.replace(".", "\\.")), c.path);
    assert.equal(t.input, "Is my claim open?", c.path);
  }
});

test("a failed call keeps the provider's message; what is not a model call is left out", async () => {
  const t = await fromRaw(turn([
    call("/v1/chat/completions", "api.openai.com", { model: "boom", messages: ask }, { error: { message: "rate limited" } }, "application/json", 429),
    call("/v1/embeddings", "api.openai.com", { model: "e", input: "x" }, { data: [] }),
  ]));
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].error.status, 429);
  assert.equal(t.calls[0].error.message, "rate limited");
});

test("the person stays a digest, the conversation and what they received carry through, and words are masked again", async () => {
  const user = "a".repeat(64);
  const t = await fromRaw(turn([call("/v1/chat/completions", "api.openai.com", { model: "m", messages: [{ role: "user", content: "write to ana@example.com" }] }, { choices: [{ message: { role: "assistant", content: "Done." } }] })], { user, user_source: "header", properties: { plan: "pro" }, conversation: "conv-9", conversation_source: "request", status: 200, delivered: { type: "text/plain", text: "Done." }, steps: [{ kind: "http", method: "GET", host: "search.local", path: "/q", status: 200, start: 1010, end: 1050 }] }));
  assert.equal(t.user, user);
  assert.deepEqual(t.properties, { plan: "pro" });
  assert.equal(t.conversation, "conv-9");
  assert.equal(t.delivered.text, "Done.");
  assert.equal(t.spans[0].host, "search.local");
  assert.equal(t.input, "write to [redacted:email]");
});

test("identify's traits carry through as given, beside properties masked again and less any name a property takes", async () => {
  const t = await fromRaw(turn([call("/v1/chat/completions", "api.openai.com", { model: "m", traits: { email: "bob@example.com" }, messages: [{ role: "user", content: "I am ana@example.com" }] }, { choices: [{ message: { role: "assistant", content: "Hi." } }] })], {
    user: "a".repeat(64), user_source: "app",
    traits: { name: "Ana Diaz", email: "ana@example.com", grade: 7, school: { city: "Oakland", phone: "+1 415 555 0100" }, ticket: "T-1" },
    properties: { ticket: "write to bo@example.com" },
  }));
  assert.deepEqual(t.traits, { name: "Ana Diaz", email: "ana@example.com", grade: 7, school: { city: "Oakland", phone: "+1 415 555 0100" } });
  assert.deepEqual(t.properties, { ticket: "write to [redacted:email]" });
  assert.equal(t.input, "I am [redacted:email]");
  assert.deepEqual(t.calls[0].settings.traits, { email: "[redacted:email]" }, "only the turn's own traits go unmasked");
});

test("traits that are not an object are dropped", async () => {
  for (const traits of ["ana@example.com", ["ana@example.com"], 7, null]) {
    const t = await fromRaw(turn([call("/v1/chat/completions", "api.openai.com", { model: "m", messages: ask }, { choices: [{ message: { role: "assistant", content: "Hi." } }] })], { traits }));
    assert.equal(t.traits, undefined);
  }
});

test("what the app sent a model is masked under any name: user is the turn's own digest alone, and a kept name keeps no object", async () => {
  const user = "a".repeat(64);
  const lookup = { id: "call_1", type: "function", function: { name: "lookup_account", arguments: JSON.stringify({ user: { email: "bob@example.com", phone: "+1 415 555 0100" } }) } };
  const t = await fromRaw(turn([call("/v1/chat/completions", "api.openai.com", { model: "m", user: "ana@example.com", messages: ask }, { choices: [{ message: { role: "assistant", content: null, tool_calls: [lookup] }, finish_reason: "tool_calls" }] })], { user, user_source: "app" }));
  assert.equal(t.user, user);
  assert.equal(t.calls[0].settings.user, "[redacted:email]");
  assert.deepEqual(t.tool_calls[0].arguments, { user: { email: "[redacted:email]", phone: "[redacted:phone]" } });
  assert.equal(t.tool_calls[0].name, "lookup_account");
});

test("a turn with no conversation id carries the digests that join it to its conversation", async () => {
  const t = await fromRaw(turn([call("/v1/chat/completions", "api.openai.com", { model: "m", messages: [{ role: "user", content: "first question here" }, { role: "assistant", content: "An earlier answer that was long enough" }, { role: "user", content: "and then?" }] }, { choices: [{ message: { role: "assistant", content: "Then this." } }] })]));
  assert.equal(t.conversation_source, "inferred");
  assert.equal(t.links.length, 1);
  assert.match(t.links[0], /^[0-9a-f]{32}$/);
});

// The runtimes that send raw bytes send a call's body only when this reader would read it as a model's.
test("each body in test/fixtures/bodies.json is a model call exactly when Cortad's reader reads it as one", () => {
  for (const c of JSON.parse(readFileSync(new URL("fixtures/bodies.json", import.meta.url), "utf8"))) {
    const read = readHttp({ api: apiOf("POST", c.path, "api-inference.huggingface.co"), path: c.path, http: { sent: [c.body], got: [""], status: 200, type: "application/json" } });
    assert.equal(read !== null, c.model, `${c.path} ${c.body}`);
  }
});
