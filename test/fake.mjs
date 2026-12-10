import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import { crc32, gunzipSync, gzipSync } from "node:zlib";
import { fromRaw } from "../js/raw.mjs";
import { protocols } from "./protocols.mjs";

// One local server standing in for Cortad and for each provider's API, answering in the shape each
// SDK parses. A request whose model is "boom" fails with a 500.

const sse = (res, events, named = false) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`${named ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`);
  res.end(named ? "" : "data: [DONE]\n\n");
};
export const KEY = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx";
// What an app's id for a person or a conversation leaves as: an HMAC keyed with its API key.
export const idDigest = (kind, id) => createHmac("sha256", KEY).update(`cortad:${kind}:${id}`).digest("hex");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The check /v1/ingest makes (src/ingest/auth.ts in the API): the key's id, and an HMAC keyed with
// the key's SHA-256 over the version, time, nonce and the body's SHA-256.
function signed(req, raw) {
  const h = req.headers;
  if (h["x-cortad-key"] !== KEY.slice(0, 15) || !/^[0-9a-f]{16,64}$/.test(h["x-cortad-nonce"] ?? "")) return false;
  const expected = createHmac("sha256", sha(KEY)).update(`v1.${h["x-cortad-timestamp"]}.${h["x-cortad-nonce"]}.${sha(raw)}`).digest("hex");
  return h["x-cortad-signature"] === `v1=${expected}` && Math.abs(Date.now() - Number(h["x-cortad-timestamp"])) < 300_000;
}

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

function openaiChat(body, res) {
  const wantsTool = body.tools?.length && !body.messages.some((m) => m.role === "tool");
  const message = wantsTool
    ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup_policy", arguments: '{"id":"P-7"}' } }] }
    : { role: "assistant", content: "Your claim is open." };
  const usage = { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17, prompt_tokens_details: { cached_tokens: 4, audio_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0, audio_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0 } };
  const finish = wantsTool ? "tool_calls" : "stop";
  if (!body.stream) return send(res, 200, { id: "c1", object: "chat.completion", created: 1, model: "gpt-test", choices: [{ index: 0, message, finish_reason: finish }], usage });
  const base = { id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-test" };
  const deltas = wantsTool
    ? [{ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "lookup_policy", arguments: "" } }] }, { tool_calls: [{ index: 0, function: { arguments: '{"id":' } }] }, { tool_calls: [{ index: 0, function: { arguments: '"P-7"}' } }] }]
    : [{ role: "assistant", content: "Your claim " }, { content: "is open." }];
  sse(res, [
    ...deltas.map((delta) => ({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })),
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] },
    { ...base, choices: [], usage },
  ]);
}

function openaiResponses(body, res) {
  const response = { id: "r1", object: "response", created_at: 1, status: "completed", model: "gpt-test", output: [{ type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Your claim is open.", annotations: [] }] }], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 2 } } };
  if (!body.stream) return send(res, 200, response);
  sse(res, [
    { type: "response.created", sequence_number: 0, response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_text.delta", sequence_number: 1, item_id: "m1", output_index: 0, content_index: 0, delta: "Your claim is open." },
    { type: "response.completed", sequence_number: 2, response },
  ], true);
}

function anthropic(body, res) {
  const message = { id: "msg_1", type: "message", role: "assistant", model: "claude-test", content: [{ type: "text", text: "Your claim is open." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 } };
  if (!body.stream) return send(res, 200, message);
  sse(res, [
    { type: "message_start", message: { ...message, content: [], stop_reason: null, usage: { ...message.usage, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Your claim " } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "is open." } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ], true);
}

function google(url, res) {
  const chunk = (text, last) => ({ candidates: [{ content: { role: "model", parts: [{ text }] }, ...(last ? { finishReason: "STOP" } : {}), index: 0 }], modelVersion: "gemini-test", ...(last ? { usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 5, thoughtsTokenCount: 1, totalTokenCount: 14 } } : {}) });
  if (url.includes(":streamGenerateContent")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const c of [chunk("Your claim ", false), chunk("is open.", true)]) res.write(`data: ${JSON.stringify(c)}\r\n\r\n`);
    return res.end();
  }
  send(res, 200, chunk("Your claim is open.", true));
}

// The Bedrock stand-ins with each AWS event stream frame's checksums filled in, as botocore checks them.
function checksummed(res) {
  const write = res.write.bind(res);
  res.write = (frame) => {
    if (Buffer.isBuffer(frame) && frame.length >= 16) {
      frame.writeUInt32BE(crc32(frame.subarray(0, 8)), 8);
      frame.writeUInt32BE(crc32(frame.subarray(0, frame.length - 4)), frame.length - 4);
    }
    return write(frame);
  };
  return res;
}

export async function fake() {
  const batches = [];
  const state = { cortad: 202, verify: 200 };
  const server = createServer((req, res) => {
    const parts = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", async () => {
      const sent = Buffer.concat(parts);
      const raw = req.headers["content-encoding"] === "gzip" ? gunzipSync(sent) : sent;
      const body = raw.length ? JSON.parse(raw) : {};
      const url = req.url;
      if (url === "/__batches") return send(res, 200, batches);
      if (url === "/__state") { Object.assign(state, body); return send(res, 200, state); }
      if (url === "/api/v1/setup/session") {
        batches.push({ url, body });
        return body.code === "EXPZRED2" ? send(res, 401, { error: "expired" }) : send(res, 200, { session: "ss_test", expires: new Date(Date.now() + 864e5).toISOString() });
      }
      if (url === "/api/v1/setup/describe") {
        batches.push({ url, auth: req.headers.authorization, body });
        return send(res, 200, { next: "add Deming to the app: https://cortad.com/skill.md#step-2-add-deming-to-the-app" });
      }
      if (url.startsWith("/api/v1/turns")) {
        if (!signed(req, sent)) return send(res, 401, { error: "unauthorized" });
        // Turns from the other runtimes are read as the API reads them.
        if (body.raw?.length) body.turns = [...(body.turns ?? []), ...(await Promise.all(body.raw.map(fromRaw)))];
        batches.push({ url, signed: true, auth: req.headers.authorization, gzip: req.headers["content-encoding"] === "gzip", body });
        return send(res, state.cortad, {});
      }
      if (url === "/api/v1/history") {
        batches.push({ url, auth: req.headers.authorization, body });
        const n = body.conversations?.length ?? 0;
        return send(res, 200, { taken: n, messages: n, left: state.historyLeft ?? 2_000, already: 0, old: 0, over: 0, ours: 0 });
      }
      if (url === "/api/v1/setup/replay") {
        batches.push({ url, auth: req.headers.authorization, body });
        return send(res, 201, { tag: '<script src="https://b.cortad.com/i/cortad.js" data-key="ct_pub_test" async></script>' });
      }
      if (url.startsWith("/api/v1/setup/verify")) {
        batches.push({ url, auth: req.headers.authorization, gzip: req.headers["content-encoding"] === "gzip", body });
        return send(res, state.verify, {});
      }
      if (body.model === "boom" || url.includes("boom")) return send(res, 500, { error: { message: "boom", type: "server_error" } });
      // A provider that compresses its answers, as most do when asked.
      if (req.headers["x-fake-gzip"]) {
        const [writeHead, end] = [res.writeHead.bind(res), res.end.bind(res)];
        res.writeHead = (status, headers) => writeHead(status, { ...headers, "content-encoding": "gzip" });
        res.end = (chunk) => end(gzipSync(chunk ?? ""));
      }
      if (url.startsWith("/proto/")) return protocols(url.slice(6), body, res);
      if (url.startsWith("/aws/")) return protocols(url.slice(4), body, checksummed(res));
      if (url.startsWith("/openai/") && url.includes("/chat/completions")) return openaiChat(body, res);
      if (url.startsWith("/openai/v1/responses")) return openaiResponses(body, res);
      if (url.startsWith("/anthropic/v1/messages")) return anthropic(body, res);
      if (url.startsWith("/google/")) return google(url, res);
      send(res, 404, { error: "no route" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, batches, state, close: () => new Promise((r) => server.close(r)) };
}
