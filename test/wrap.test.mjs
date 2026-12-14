import Anthropic from "@anthropic-ai/sdk";
import { createOpenAI } from "@ai-sdk/openai";
import { GoogleGenAI } from "@google/genai";
import * as ai from "ai";
import OpenAI, { AzureOpenAI } from "openai";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// Each SDK, wrapped, against a local stand-in for its API: the app gets exactly what the SDK gives
// it, and Cortad gets the turn with every call, its messages, output, usage and tool calls.

let server, deming, openai, raw, anthropic, google, model;

before(async () => {
  server = await fake();
  process.env.CORTAD_API_KEY = KEY;
  process.env.CORTAD_URL = server.origin;
  ({ deming } = await import("../js/deming.mjs"));
  const o = { apiKey: "sk-test", baseURL: `${server.origin}/openai/v1`, maxRetries: 0 };
  openai = deming.wrap(new OpenAI(o));
  raw = new OpenAI(o);
  anthropic = deming.wrap(new Anthropic({ apiKey: "sk-ant-test", baseURL: `${server.origin}/anthropic`, maxRetries: 0 }));
  google = deming.wrap(new GoogleGenAI({ apiKey: "g-test", httpOptions: { baseUrl: `${server.origin}/google` } }));
  deming.wrap(ai);
  model = createOpenAI({ apiKey: "sk-test", baseURL: `${server.origin}/openai/v1` }).chat("gpt-test");
});
after(() => server.close());

const VISIT = "01938f2a-7b3c-7d4e-9f00-123456789abc";

async function turnOf(run) {
  const turn = deming.begin({ user: "u_42", conversation: "c_1", input: "Is my claim open?", visit: VISIT });
  const output = await run();
  turn.end(output);
  await deming.flush();
  const found = server.batches.flatMap((b) => b.body.turns ?? []).find((t) => t.id === turn.id);
  assert.ok(found, "the turn reached Cortad");
  assert.equal(found.user, idDigest("user", "u_42"), "the person goes out as the digest every path makes");
  assert.equal(found.conversation, idDigest("conversation", "c_1"), "and so does the conversation");
  assert.doesNotMatch(JSON.stringify(server.batches.map((b) => b.body)), /u_42|"c_1"/);
  assert.equal(found.visit, VISIT, "the page tag's visit goes with the turn");
  return { turn: found, output };
}

const ask = [{ role: "system", content: "You help with motor claims." }, { role: "user", content: "Is my claim open?" }];

test("turns begun one after another in one context hold no reference to the ones before", () => {
  let last;
  for (let i = 0; i < 3; i++) {
    last = deming.begin({ user: "u", conversation: "c", input: "q" });
    last.end("a");
  }
  assert.equal(last.parent, undefined);
});

test("identify's traits go with the person's later turns as given, and a property of the same name goes masked", async () => {
  deming.identify("u_7", { plan: "pro", seats: 3, email: "ana@example.com", phone: "+1 415 555 0100" });
  deming.identify("u_7", { seats: 4 });
  const turn = deming.begin({ user: "u_7", input: "Hi", properties: { plan: "team", email: "bo@example.com", note: "call 415-555-0199" } });
  turn.end("Hello.");
  const other = deming.begin({ user: "u_8", input: "Hi" });
  other.end("Hello.");
  await deming.flush();
  const sent = server.batches.flatMap((b) => b.body.turns ?? []);
  const mine = sent.find((t) => t.id === turn.id);
  assert.deepEqual(mine.traits, { seats: 4, phone: "+1 415 555 0100" });
  assert.deepEqual(mine.properties, { plan: "team", email: "[redacted:email]", note: "call [redacted:phone]" });
  assert.equal(sent.find((t) => t.id === other.id).traits, undefined);
  assert.equal(sent.find((t) => t.id === other.id).properties, undefined);
});

test("identify keeps the traits of the 10,000 people named last, however many it has named", async () => {
  deming.identify("first", { plan: "old" });
  for (let i = 0; i < 25_000; i++) deming.identify(`p${i}`, { n: i });
  const turns = ["p24999", "p15000", "first"].map((user) => {
    const turn = deming.begin({ user, input: "Hi" });
    turn.end("Hello.");
    return turn;
  });
  await deming.flush();
  const sent = server.batches.flatMap((b) => b.body.turns ?? []);
  const [last, tenThousandAgo, first] = turns.map((turn) => sent.find((t) => t.id === turn.id).traits);
  assert.deepEqual([last, tenThousandAgo, first], [{ n: 24999 }, { n: 15000 }, undefined]);
});

test("OpenAI chat: the same result as the bare client, and the call in the turn", async () => {
  const bare = await raw.chat.completions.create({ model: "gpt-test", messages: ask, temperature: 0.2 });
  const { turn, output } = await turnOf(() => openai.chat.completions.create({ model: "gpt-test", messages: ask, temperature: 0.2 }));
  assert.deepEqual(JSON.parse(JSON.stringify(output)), JSON.parse(JSON.stringify(bare)));
  const [call] = turn.calls;
  assert.equal(call.provider, "openai");
  assert.equal(call.model, "gpt-test");
  assert.deepEqual(call.settings, { temperature: 0.2 });
  assert.equal(call.messages.length, 2);
  assert.equal(call.output[0].content, "Your claim is open.");
  assert.deepEqual(call.usage, { input: 12, output: 5, cached: 4, reasoning: 0 });
  assert.equal(call.finish, "stop");
  assert.equal(server.batches.at(-1).gzip, true);
  assert.equal(server.batches.at(-1).signed, true);
  assert.equal(server.batches.at(-1).auth, undefined);
});

test("OpenAI chat, streamed with a tool: chunks rebuilt, the tool call paired with its result, history counted once", async () => {
  const tools = [{ type: "function", function: { name: "lookup_policy", parameters: { type: "object", properties: { id: { type: "string" } } } } }];
  const { turn } = await turnOf(async () => {
    const messages = [...ask];
    const stream = await openai.chat.completions.create({ model: "gpt-test", messages, tools, stream: true, stream_options: { include_usage: true } });
    const seen = [];
    for await (const chunk of stream) seen.push(chunk);
    assert.equal(seen.length, 5);
    const toolCall = { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup_policy", arguments: '{"id":"P-7"}' } }] };
    messages.push(toolCall, { role: "tool", tool_call_id: "call_1", content: '{"status":"open"}' });
    const second = await openai.chat.completions.create({ model: "gpt-test", messages, tools, stream: true });
    let text = "";
    for await (const chunk of second) text += chunk.choices[0]?.delta?.content ?? "";
    return text;
  });
  assert.equal(turn.output, "Your claim is open.");
  const [first, second] = turn.calls;
  assert.equal(first.output[0].tool_calls[0].function.arguments, '{"id":"P-7"}');
  assert.equal(first.finish, "tool_calls");
  assert.ok(first.first_token >= first.start && first.end >= first.first_token);
  assert.equal(second.prior, 2);
  assert.equal(second.messages.length, 2);
  assert.deepEqual(turn.tool_calls.map(({ id, name, arguments: a, result }) => ({ id, name, a, result })), [{ id: "call_1", name: "lookup_policy", a: { id: "P-7" }, result: '{"status":"open"}' }]);
});

test("OpenAI helpers on the same client: parse, stream and withResponse are watched and unchanged", async () => {
  const { turn } = await turnOf(async () => {
    const parsed = await openai.chat.completions.parse({ model: "gpt-test", messages: ask });
    assert.equal(parsed.choices[0].message.content, "Your claim is open.");
    const helper = openai.chat.completions.stream({ model: "gpt-test", messages: ask });
    const final = await helper.finalChatCompletion();
    assert.equal(final.choices[0].message.content, "Your claim is open.");
    const { data, response } = await openai.chat.completions.create({ model: "gpt-test", messages: ask }).withResponse();
    assert.equal(response.status, 200);
    return data.choices[0].message.content;
  });
  assert.equal(turn.calls.length, 3);
  assert.ok(turn.calls.every((c) => c.output[0]?.content === "Your claim is open."));
});

test("asResponse leaves the body unread for the app", async () => {
  const res = await openai.chat.completions.create({ model: "gpt-test", messages: ask }).asResponse();
  assert.equal(res.bodyUsed, false);
  assert.equal((await res.json()).choices[0].message.content, "Your claim is open.");
});

test("OpenAI responses, plain and streamed", async () => {
  const { turn } = await turnOf(async () => {
    const plain = await openai.responses.create({ model: "gpt-test", instructions: "Be brief.", input: "Is my claim open?" });
    const stream = await openai.responses.create({ model: "gpt-test", input: "Is my claim open?", stream: true });
    for await (const _ of stream);
    return plain.output_text;
  });
  assert.equal(turn.output, "Your claim is open.");
  assert.equal(turn.calls.length, 2);
  assert.deepEqual(turn.calls[0].messages[0], { role: "system", content: "Be brief." });
  assert.deepEqual(turn.calls[1].usage, { input: 10, output: 5, cached: 0, reasoning: 2 });
  assert.equal(turn.calls[1].finish, "completed");
});

test("Anthropic: create, streamed create and the stream helper", async () => {
  const { turn } = await turnOf(async () => {
    const plain = await anthropic.messages.create({ model: "claude-test", max_tokens: 100, system: "You help with motor claims.", messages: [{ role: "user", content: "Is my claim open?" }] });
    const stream = await anthropic.messages.create({ model: "claude-test", max_tokens: 100, messages: [{ role: "user", content: "Is my claim open?" }], stream: true });
    for await (const _ of stream);
    const helper = await anthropic.messages.stream({ model: "claude-test", max_tokens: 100, messages: [{ role: "user", content: "Is my claim open?" }] }).finalMessage();
    assert.equal(helper.content[0].text, "Your claim is open.");
    return plain.content[0].text;
  });
  assert.equal(turn.calls.length, 3);
  for (const c of turn.calls) {
    assert.equal(c.output[0].content[0].text, "Your claim is open.");
    assert.equal(c.finish, "end_turn");
    assert.deepEqual(c.usage, { input: 13, output: 5, cached: 3 });
  }
  assert.deepEqual(turn.calls[0].messages[0], { role: "system", content: "You help with motor claims." });
  assert.deepEqual(turn.calls[0].settings, { max_tokens: 100 });
});

test("Google GenAI: generateContent, its stream and chats", async () => {
  const { turn } = await turnOf(async () => {
    const plain = await google.models.generateContent({ model: "gemini-test", contents: "Is my claim open?", config: { temperature: 0.1, systemInstruction: "Be brief." } });
    let text = "";
    for await (const c of await google.models.generateContentStream({ model: "gemini-test", contents: "Is my claim open?" })) text += c.text;
    assert.equal(text, "Your claim is open.");
    await google.chats.create({ model: "gemini-test" }).sendMessage({ message: "Is my claim open?" });
    return plain.text;
  });
  assert.equal(turn.calls.length, 3);
  assert.deepEqual(turn.calls[0].settings, { temperature: 0.1 });
  assert.equal(turn.calls[1].output[0].parts[0].text, "Your claim is open.");
  assert.deepEqual(turn.calls[1].usage, { input: 8, output: 5, reasoning: 1 });
  assert.equal(turn.calls[1].finish, "STOP");
});

test("AI SDK: generateText and streamText through its telemetry registry", async () => {
  const { turn } = await turnOf(async () => {
    const { text } = await ai.generateText({ model, system: "You help with motor claims.", prompt: "Is my claim open?", temperature: 0.3 });
    const result = ai.streamText({ model, prompt: "Is my claim open?" });
    assert.equal(await result.text, "Your claim is open.");
    return text;
  });
  assert.equal(turn.calls.length, 2);
  assert.equal(turn.calls[0].provider, "openai.chat");
  assert.equal(turn.calls[0].model, "gpt-test");
  assert.deepEqual(turn.calls[0].settings, { temperature: 0.3 });
  assert.equal(turn.calls[0].output[0].content[0].text, "Your claim is open.");
  assert.equal(turn.calls[0].usage.input, 12);
});

test("a failing model call reaches the app as before and is recorded with its error", async () => {
  const { turn } = await turnOf(async () => {
    await assert.rejects(openai.chat.completions.create({ model: "boom", messages: ask }), (e) => e.status === 500);
    return "sorry";
  });
  assert.equal(turn.calls[0].error.status, 500);
});

test("another endpoint reached through the OpenAI client, such as Azure OpenAI, is captured the same way", async () => {
  const azure = deming.wrap(new AzureOpenAI({ apiKey: "az-test", endpoint: server.origin, apiVersion: "2024-10-21", deployment: "gpt-test", maxRetries: 0 }));
  const { turn } = await turnOf(() => azure.chat.completions.create({ model: "gpt-test", messages: ask }));
  assert.deepEqual([turn.calls[0].provider, turn.calls[0].model, turn.calls[0].output[0].content], ["openai", "gpt-test", "Your claim is open."]);
});

test("a call outside any turn goes out on its own", async () => {
  await openai.chat.completions.create({ model: "gpt-test", messages: ask });
  await deming.flush();
  const last = server.batches.at(-1).body.turns.at(-1);
  assert.equal(last.conversation, undefined);
  assert.equal(last.calls.length, 1);
});

test("concurrent turns keep their own calls", async () => {
  const run = (n) => turnOf(async () => {
    await new Promise((r) => setTimeout(r, 5 * n));
    await openai.chat.completions.create({ model: "gpt-test", messages: [{ role: "user", content: `question ${n}` }] });
    return n;
  });
  const turns = await Promise.all([1, 2, 3].map(run));
  for (const { turn, output } of turns) {
    assert.equal(turn.calls.length, 1);
    assert.equal(turn.calls[0].messages[0].content, `question ${output}`);
  }
});

test("wrapping twice watches once", async () => {
  deming.wrap(openai);
  const { turn } = await turnOf(() => openai.chat.completions.create({ model: "gpt-test", messages: ask }));
  assert.equal(turn.calls.length, 1);
});
