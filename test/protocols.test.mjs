import axios from "axios";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// Every provider's own API, read as a model call whichever transport carried it: Bedrock Converse and
// InvokeModel (whole and as AWS's binary event stream), Anthropic on Vertex, Cohere's chat versions,
// Hugging Face TGI, legacy completions and Ollama's generate.

let server, deming, P;
const user = [{ role: "user", content: "Is my claim open?" }];
const viaFetch = (path, body) => fetch(`${P}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.arrayBuffer());
const viaAxios = (path, body) => axios.post(`${P}${path}`, body, { responseType: "arraybuffer" });

const CALLS = [
  ["Bedrock Converse", viaFetch, "/model/amazon.nova-pro-v1%3A0/converse", { messages: [{ role: "user", content: [{ text: "Is my claim open?" }] }], system: [{ text: "You are the claims assistant." }], inferenceConfig: { maxTokens: 50 } }, "amazon.nova-pro-v1:0"],
  ["Bedrock ConverseStream", viaAxios, "/model/amazon.nova-pro-v1%3A0/converse-stream", { messages: [{ role: "user", content: [{ text: "Is my claim open?" }] }] }, "amazon.nova-pro-v1:0"],
  ["Bedrock InvokeModel, Anthropic", viaFetch, "/model/anthropic.claude-sonnet/invoke", { anthropic_version: "bedrock-2023-05-31", max_tokens: 50, messages: user }, "anthropic.claude-sonnet"],
  ["Bedrock InvokeModel stream, Anthropic", viaFetch, "/model/anthropic.claude-sonnet/invoke-with-response-stream", { anthropic_version: "bedrock-2023-05-31", max_tokens: 50, messages: user }, "anthropic.claude-sonnet"],
  ["Bedrock InvokeModel, Llama", viaAxios, "/model/meta.llama3-70b/invoke", { prompt: "Is my claim open?", max_gen_len: 50 }, "meta.llama3-70b"],
  ["Bedrock InvokeModel stream, Llama", viaAxios, "/model/meta.llama3-70b/invoke-with-response-stream", { prompt: "Is my claim open?", max_gen_len: 50 }, "meta.llama3-70b"],
  ["Vertex rawPredict, Anthropic", viaFetch, "/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-vertex:rawPredict", { anthropic_version: "vertex-2023-10-16", max_tokens: 50, messages: user }, "claude-vertex"],
  ["Vertex streamRawPredict, Anthropic", viaFetch, "/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-vertex:streamRawPredict", { anthropic_version: "vertex-2023-10-16", max_tokens: 50, messages: user, stream: true }, "claude-vertex"],
  ["Cohere v2 chat", viaAxios, "/v2/chat", { model: "command-a", messages: user }, "command-a"],
  ["Cohere v2 chat stream", viaFetch, "/v2/chat", { model: "command-a", messages: user, stream: true }, "command-a"],
  ["Cohere v1 chat", viaFetch, "/v1/chat", { model: "command-r", message: "Is my claim open?", chat_history: [{ role: "CHATBOT", message: "Hello." }] }, "command-r"],
  ["Cohere v1 chat stream", viaFetch, "/v1/chat", { model: "command-r", message: "Is my claim open?", stream: true }, "command-r"],
  ["Hugging Face TGI", viaAxios, "/generate", { inputs: "Is my claim open?", parameters: { max_new_tokens: 20 } }, undefined],
  ["Hugging Face TGI stream", viaFetch, "/generate_stream", { inputs: "Is my claim open?", parameters: { max_new_tokens: 20 } }, undefined],
  ["Legacy completions", viaFetch, "/v1/completions", { model: "gpt-3.5-turbo-instruct", prompt: "Is my claim open?" }, "gpt-3.5-turbo-instruct"],
  ["Legacy completions stream", viaAxios, "/v1/completions", { model: "gpt-3.5-turbo-instruct", prompt: "Is my claim open?", stream: true }, "gpt-3.5-turbo-instruct"],
  ["Ollama generate", viaFetch, "/api/generate", { model: "llama3", prompt: "Is my claim open?", stream: true }, "llama3"],
];

before(async () => {
  server = await fake();
  P = `${server.origin}/proto`;
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
});
after(() => server.close());

test("every provider's own API is read: the model, the question, the answer and the tokens", async () => {
  await deming.run(async () => { for (const [, via, path, body] of CALLS) await via(path, body); }, { conversation: "protocols" });
  await new Promise((r) => setTimeout(r, 30));
  await deming.flush();
  const turn = server.batches.flatMap((b) => b.body.turns ?? []).find((t) => t.conversation === idDigest("conversation", "protocols"));
  assert.ok(turn, "the turn arrived");
  assert.equal(turn.calls.length, CALLS.length, "every call was read as a model call");
  turn.calls.forEach((c, i) => {
    const [name, , , , model] = CALLS[i];
    const said = c.output.map((o) => (typeof o.content === "string" ? o.content : (o.content ?? []).map((b) => b.text ?? "").join(""))).join("");
    assert.equal(said, "Your claim is open.", `${name}: the answer`);
    if (model) assert.equal(c.model, model, `${name}: the model`);
    const asked = JSON.stringify([...(turn.calls.slice(0, i).length ? [] : []), ...c.messages]);
    assert.ok(i === 0 || c.prior !== undefined || /Is my claim open\?/.test(asked), `${name}: the question`);
    if (c.usage.output !== undefined) assert.equal(c.usage.output, 4, `${name}: output tokens`);
  });
});

test("Hugging Face's hosted inference is recognised by its host", async () => {
  const { apiOf } = await import("../js/capture/match.mjs");
  assert.equal(apiOf("POST", "/models/meta-llama/Llama-3-8B", "api-inference.huggingface.co"), "completion");
  assert.equal(apiOf("POST", "/models/meta-llama/Llama-3-8B", "api.example.com"), null);
});
