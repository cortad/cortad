// Stand-ins for providers' own APIs, answering in each one's real wire format: Bedrock's binary event
// stream, Cohere's chat versions, Vertex's rawPredict, Hugging Face TGI and Inference, legacy
// completions and Ollama's generate. Every answer is "Your claim is open." with usage 7 in and 4 out.

const ANSWER = "Your claim is open.";
const HALVES = ["Your claim ", "is open."];

// AWS event stream frames. Cortad does not check the CRCs, so they are zero here.
function frame(type, payload) {
  const name = Buffer.from(":event-type");
  const value = Buffer.from(type);
  const headers = Buffer.concat([Buffer.from([name.length]), name, Buffer.from([7]), Buffer.from([value.length >> 8, value.length & 255]), value]);
  const body = Buffer.from(JSON.stringify(payload));
  const total = 12 + headers.length + body.length + 4;
  const out = Buffer.alloc(total);
  out.writeUInt32BE(total, 0);
  out.writeUInt32BE(headers.length, 4);
  headers.copy(out, 12);
  body.copy(out, 12 + headers.length);
  return out;
}
const stream = (res, frames) => { res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" }); for (const f of frames) res.write(f); res.end(); };
const sse = (res, events, named = false) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const e of events) res.write(`${named ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`); res.end(); };
const ndjson = (res, lines) => { res.writeHead(200, { "content-type": "application/x-ndjson" }); for (const l of lines) res.write(`${JSON.stringify(l)}\n`); res.end(); };
const send = (res, body) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

const anthropicMessage = (model) => ({ id: "m", type: "message", role: "assistant", model, content: [{ type: "text", text: ANSWER }], stop_reason: "end_turn", usage: { input_tokens: 7, output_tokens: 4 } });
const anthropicEvents = (model) => [
  { type: "message_start", message: { ...anthropicMessage(model), content: [], stop_reason: null, usage: { input_tokens: 7, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  ...HALVES.map((text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
  { type: "message_stop" },
];

export function protocols(url, body, res) {
  const model = decodeURIComponent(url.match(/models?\/([^/:?]+)/)?.[1] ?? body.model ?? "m");
  if (url.endsWith("/converse")) return send(res, { output: { message: { role: "assistant", content: [{ text: ANSWER }] } }, stopReason: "end_turn", usage: { inputTokens: 7, outputTokens: 4 } });
  if (url.endsWith("/converse-stream")) return stream(res, [frame("messageStart", { role: "assistant" }), ...HALVES.map((text) => frame("contentBlockDelta", { contentBlockIndex: 0, delta: { text } })), frame("contentBlockStop", { contentBlockIndex: 0 }), frame("messageStop", { stopReason: "end_turn" }), frame("metadata", { usage: { inputTokens: 7, outputTokens: 4 } })]);
  if (url.endsWith("/invoke-with-response-stream")) {
    const events = body.anthropic_version ? anthropicEvents(model) : HALVES.map((generation, i) => ({ generation, ...(i ? { stop_reason: "stop", prompt_token_count: 7, generation_token_count: 4 } : {}) }));
    return stream(res, events.map((e) => frame("chunk", { bytes: Buffer.from(JSON.stringify(e)).toString("base64") })));
  }
  if (url.endsWith("/invoke")) return send(res, body.anthropic_version ? anthropicMessage(model) : { generation: ANSWER, stop_reason: "stop", prompt_token_count: 7, generation_token_count: 4 });
  if (url.endsWith(":rawPredict")) return send(res, anthropicMessage(model));
  if (url.endsWith(":streamRawPredict")) return sse(res, anthropicEvents(model), true);
  if (url.endsWith("/v2/chat")) {
    if (!body.stream) return send(res, { id: "c", finish_reason: "COMPLETE", message: { role: "assistant", content: [{ type: "text", text: ANSWER }] }, usage: { tokens: { input_tokens: 7, output_tokens: 4 } } });
    return sse(res, [{ type: "message-start" }, ...HALVES.map((text) => ({ type: "content-delta", index: 0, delta: { message: { content: { text } } } })), { type: "message-end", delta: { finish_reason: "COMPLETE", usage: { tokens: { input_tokens: 7, output_tokens: 4 } } } }], true);
  }
  if (url.endsWith("/v1/chat")) {
    if (!body.stream) return send(res, { text: ANSWER, finish_reason: "COMPLETE", meta: { tokens: { input_tokens: 7, output_tokens: 4 } } });
    return ndjson(res, [...HALVES.map((text) => ({ event_type: "text-generation", text })), { event_type: "stream-end", response: { text: ANSWER, finish_reason: "COMPLETE", meta: { tokens: { input_tokens: 7, output_tokens: 4 } } } }]);
  }
  if (url.endsWith("/generate")) return send(res, { generated_text: ANSWER });
  if (url.endsWith("/generate_stream")) return sse(res, HALVES.map((text, i) => ({ token: { text }, generated_text: i ? ANSWER : null })));
  if (url.endsWith("/completions")) {
    if (!body.stream) return send(res, { id: "c", object: "text_completion", model, choices: [{ text: ANSWER, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 4 } });
    return sse(res, HALVES.map((text, i) => ({ id: "c", object: "text_completion", model, choices: [{ text, finish_reason: i ? "stop" : null }], ...(i ? { usage: { prompt_tokens: 7, completion_tokens: 4 } } : {}) })));
  }
  if (url.endsWith("/api/generate")) return ndjson(res, HALVES.map((response, i) => ({ model, response, done: Boolean(i), ...(i ? { done_reason: "stop", prompt_eval_count: 7, eval_count: 4 } : {}) })));
  if (url.includes("/models/")) return send(res, [{ generated_text: ANSWER }]);
  res.writeHead(404);
  res.end();
}
