import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// The SDKs apps actually run, across their major versions: older majors sent through node-fetch, newer
// ones through the runtime's fetch, each with its own retries and stream readers. Every one is called
// whole and streamed inside a turn, with nothing but the register line, and must arrive as calls
// carrying the answer the stand-in gave.

let server, deming, origin;
const ANSWER = "Your claim is open.";
const messages = [{ role: "user", content: "Is my claim open?" }];
const drain = async (stream) => { for await (const _ of stream); };

before(async () => {
  server = await fake();
  origin = server.origin;
  process.env.CORTAD_URL = origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
});
after(() => server.close());

const openaiLike = (pkg) => async () => {
  const { default: OpenAI } = await import(pkg);
  const c = new OpenAI({ apiKey: "sk-test", baseURL: `${origin}/openai/v1`, maxRetries: 0 });
  await c.chat.completions.create({ model: "gpt-test", messages });
  await drain(await c.chat.completions.create({ model: "gpt-test", messages, stream: true }));
};

const aiSdk = (ai, provider) => async () => {
  const { generateText, streamText } = await import(ai);
  const { createOpenAI } = await import(provider);
  const model = createOpenAI({ apiKey: "sk-test", baseURL: `${origin}/openai/v1` })("gpt-test");
  await generateText({ model, prompt: "Is my claim open?", maxRetries: 0 });
  const streamed = streamText({ model, prompt: "Is my claim open?", maxRetries: 0 });
  await drain(streamed.textStream);
};

const SDKS = {
  "openai 4 (node-fetch)": openaiLike("openai-4"),
  "openai 5": openaiLike("openai-5"),
  "openai 6": openaiLike("openai-6"),
  "openai 7": openaiLike("openai"),
  "@anthropic-ai/sdk 0.39 (node-fetch)": async () => {
    const { default: Anthropic } = await import("anthropic-0");
    const c = new Anthropic({ apiKey: "sk-ant-test", baseURL: `${origin}/anthropic`, maxRetries: 0 });
    await c.messages.create({ model: "claude-test", max_tokens: 64, messages });
    await drain(await c.messages.create({ model: "claude-test", max_tokens: 64, messages, stream: true }));
  },
  "@anthropic-ai/sdk 1": async () => {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const c = new Anthropic({ apiKey: "sk-ant-test", baseURL: `${origin}/anthropic`, maxRetries: 0 });
    await c.messages.create({ model: "claude-test", max_tokens: 64, messages });
    await drain(c.messages.stream({ model: "claude-test", max_tokens: 64, messages }));
  },
  "groq-sdk 0 (node-fetch)": async () => {
    const { default: Groq } = await import("groq-0");
    const c = new Groq({ apiKey: "gsk_test", baseURL: origin, maxRetries: 0 });
    await c.chat.completions.create({ model: "gpt-test", messages });
    await drain(await c.chat.completions.create({ model: "gpt-test", messages, stream: true }));
  },
  "@google/generative-ai": async () => {
    const { GoogleGenerativeAI } = await import("@google/generative-ai");
    const m = new GoogleGenerativeAI("test").getGenerativeModel({ model: "gemini-test" }, { baseUrl: `${origin}/google` });
    await m.generateContent("Is my claim open?");
    await drain((await m.generateContentStream("Is my claim open?")).stream);
  },
  "@google/genai 1": async () => {
    const { GoogleGenAI } = await import("genai-1");
    const c = new GoogleGenAI({ apiKey: "test", httpOptions: { baseUrl: `${origin}/google` } });
    await c.models.generateContent({ model: "gemini-test", contents: "Is my claim open?" });
    await drain(await c.models.generateContentStream({ model: "gemini-test", contents: "Is my claim open?" }));
  },
  "@mistralai/mistralai 1": async () => {
    const { Mistral } = await import("@mistralai/mistralai");
    const c = new Mistral({ apiKey: "test", serverURL: `${origin}/openai` });
    await c.chat.complete({ model: "mistral-test", messages });
    await drain(await c.chat.stream({ model: "mistral-test", messages }));
  },
  "cohere-ai 7": async () => {
    const { CohereClientV2 } = await import("cohere-ai");
    const c = new CohereClientV2({ token: "test", environment: `${origin}/proto` });
    await c.chat({ model: "command-test", messages });
    await drain(await c.chatStream({ model: "command-test", messages }));
  },
  "ai 4 with @ai-sdk/openai 1": aiSdk("ai-4", "ai-sdk-openai-1"),
  "ai 5 with @ai-sdk/openai 2": aiSdk("ai-5", "ai-sdk-openai-2"),
  "ai 7 with @ai-sdk/openai 4": aiSdk("ai", "@ai-sdk/openai"),
  "@langchain/openai 1": async () => {
    const { ChatOpenAI } = await import("@langchain/openai");
    const c = new ChatOpenAI({ apiKey: "sk-test", model: "gpt-test", maxRetries: 0, configuration: { baseURL: `${origin}/openai/v1` } });
    await c.invoke("Is my claim open?");
    await drain(await c.stream("Is my claim open?"));
  },
};

for (const [name, calls] of Object.entries(SDKS)) {
  test(`${name}: whole and streamed calls arrive with their answer`, async () => {
    await deming.run(calls, { conversation: name });
    await new Promise((r) => setTimeout(r, 30));
    await deming.flush();
    const turn = server.batches.flatMap((b) => b.body.turns ?? []).find((t) => t.conversation === idDigest("conversation", name));
    assert.ok(turn, "no turn arrived");
    assert.equal(turn.calls.length, 2, `calls: ${JSON.stringify(turn.calls.map((c) => c.model))}`);
    for (const call of turn.calls) {
      assert.ok(JSON.stringify(call.output).includes(ANSWER), `output: ${JSON.stringify(call.output)}`);
      assert.ok(call.usage?.output > 0, `usage: ${JSON.stringify(call.usage)}`);
    }
  });
}
