// Providers whose own API is not the OpenAI, Anthropic or Google shape, read into one of those, so
// shapes.mjs reads every model call the same way. Each takes the request's JSON, the response's bytes
// and whether it streamed, and returns { api, params, result | chunks } or null.

import { events, json } from "./read.mjs";

const utf8 = new TextDecoder();

// AWS's event stream, as Bedrock streams: frames of [total length, headers length, prelude CRC,
// headers, payload, CRC]. Each frame's :event-type header names its JSON payload.
export function eventStream(bytes) {
  const out = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 16 <= bytes.byteLength;) {
    const total = view.getUint32(at);
    const headers = view.getUint32(at + 4);
    if (total < 16 || at + total > bytes.byteLength) break;
    let h = at + 12;
    const end = h + headers;
    const named = {};
    while (h < end) {
      const nameLength = bytes[h];
      const name = utf8.decode(bytes.subarray(h + 1, h + 1 + nameLength));
      h += 1 + nameLength;
      const type = bytes[h++];
      if (type === 7) { const n = view.getUint16(h); named[name] = utf8.decode(bytes.subarray(h + 2, h + 2 + n)); h += 2 + n; }
      else if (type === 6) { h += 2 + view.getUint16(h); }
      else if (type === 0 || type === 1) {}
      else if (type === 2) h += 1;
      else if (type === 3) h += 2;
      else if (type === 4) h += 4;
      else if (type === 5 || type === 8) h += 8;
      else if (type === 9) h += 16;
      else break;
    }
    out.push({ type: named[":event-type"] ?? named[":exception-type"], payload: json(utf8.decode(bytes.subarray(end, at + total - 4))) });
    at += total;
  }
  return out;
}

// Bedrock ConverseStream, put back together as the one Converse answer it streamed.
export function converseStream(frames) {
  const content = [];
  let stopReason;
  let usage;
  for (const { type, payload: p } of frames) {
    if (!p) continue;
    const i = p.contentBlockIndex ?? 0;
    if (type === "contentBlockStart" && p.start?.toolUse) content[i] = { toolUse: { ...p.start.toolUse, input: "" } };
    else if (type === "contentBlockDelta") {
      if (p.delta?.text !== undefined) content[i] = { text: (content[i]?.text ?? "") + p.delta.text };
      else if (p.delta?.toolUse) { content[i] ??= { toolUse: { input: "" } }; content[i].toolUse.input += p.delta.toolUse.input ?? ""; }
    } else if (type === "messageStop") stopReason = p.stopReason;
    else if (type === "metadata") usage = p.usage;
  }
  for (const b of content) if (b?.toolUse && typeof b.toolUse.input === "string") b.toolUse.input = json(b.toolUse.input) ?? b.toolUse.input;
  return { output: { message: { role: "assistant", content: content.filter(Boolean) } }, stopReason, usage };
}

// InvokeModelWithResponseStream: each chunk's bytes are the provider's own stream event.
export const invokeStream = (frames) => frames.filter((f) => f.type === "chunk" && f.payload?.bytes).map((f) => json(utf8.decode(Uint8Array.from(atob(f.payload.bytes), (c) => c.charCodeAt(0))))).filter(Boolean);

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => c?.text ?? "").join("") : "");
const chat = (model, text, finish, usage, toolCalls) => ({ model, choices: [{ message: { role: "assistant", content: text, ...(toolCalls?.length ? { tool_calls: toolCalls } : {}) }, finish_reason: finish }], usage });

// Cohere's own chat: version 2 (messages) and version 1 (message and chat_history), whole or streamed.
export function cohere(p, body, stream) {
  if (Array.isArray(p.messages)) {
    const params = { ...p, messages: p.messages.map((m) => ({ ...m, content: textOf(m.content) })) };
    if (!stream) {
      const r = json(body);
      const usage = r?.usage?.tokens ?? {};
      return { api: "openai.chat", params, result: r && chat(p.model, textOf(r.message?.content), r.finish_reason, { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens }, r.message?.tool_calls) };
    }
    let text = "";
    let finish;
    let usage = {};
    const calls = [];
    for (const e of events(body)) {
      if (e.type === "content-delta") text += e.delta?.message?.content?.text ?? "";
      else if (e.type === "tool-call-start") calls[e.index ?? calls.length] = { ...e.delta?.message?.tool_calls, function: { ...e.delta?.message?.tool_calls?.function } };
      else if (e.type === "tool-call-delta" && calls[e.index ?? 0]) calls[e.index ?? 0].function.arguments = (calls[e.index ?? 0].function.arguments ?? "") + (e.delta?.message?.tool_calls?.function?.arguments ?? "");
      else if (e.type === "message-end") { finish = e.delta?.finish_reason; usage = e.delta?.usage?.tokens ?? {}; }
    }
    return { api: "openai.chat", params, result: chat(p.model, text, finish, { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens }, calls.filter(Boolean)) };
  }
  const history = (p.chat_history ?? []).map((m) => ({ role: /^(chatbot|assistant)$/i.test(m.role) ? "assistant" : /^system$/i.test(m.role) ? "system" : "user", content: m.message ?? m.text ?? "" }));
  const params = { model: p.model, messages: [...(p.preamble ? [{ role: "system", content: p.preamble }] : []), ...history, { role: "user", content: p.message }] };
  const lines = stream ? body.split("\n").map(json).filter(Boolean) : [];
  const r = stream ? lines.find((l) => l.event_type === "stream-end")?.response ?? { text: lines.filter((l) => l.event_type === "text-generation").map((l) => l.text).join("") } : json(body);
  const tokens = r?.meta?.tokens ?? r?.meta?.billed_units ?? {};
  return { api: "openai.chat", params, result: r && chat(p.model, r.text ?? "", r.finish_reason, { prompt_tokens: tokens.input_tokens, completion_tokens: tokens.output_tokens }) };
}

// A prompt in, text out: OpenAI's legacy completions, Ollama's generate, Hugging Face TGI and its
// hosted Inference API, and Bedrock InvokeModel for Llama, Mistral, Titan and Command.
export function completion(p, body, stream, model) {
  const prompt = p.prompt ?? p.inputs ?? p.inputText ?? p.message;
  const params = { model: p.model ?? model, messages: [...(p.system ? [{ role: "system", content: p.system }] : []), { role: "user", content: Array.isArray(prompt) ? prompt.join("\n") : String(prompt ?? "") }] };
  let text = "";
  let finish;
  let usage = {};
  if (stream) {
    const parts = events(body);
    const lines = parts.length ? parts : body.split("\n").map(json).filter(Boolean);
    for (const e of lines) {
      text += e.choices?.[0]?.text ?? e.response ?? e.token?.text ?? e.generation ?? e.outputText ?? e.outputs?.[0]?.text ?? "";
      finish = e.choices?.[0]?.finish_reason ?? e.done_reason ?? e.details?.finish_reason ?? e.stop_reason ?? finish;
      if (e.usage) usage = e.usage;
      if (e.generated_text != null && !text) text = e.generated_text;
    }
  } else {
    const r = json(body);
    const first = Array.isArray(r) ? r[0] : r;
    text = first?.choices?.[0]?.text ?? first?.response ?? first?.generated_text ?? first?.generation ?? first?.outputs?.[0]?.text ?? first?.results?.[0]?.outputText ?? first?.text ?? "";
    finish = first?.choices?.[0]?.finish_reason ?? first?.done_reason ?? first?.stop_reason ?? first?.details?.finish_reason;
    usage = first?.usage ?? { prompt_tokens: first?.prompt_eval_count ?? first?.prompt_token_count, completion_tokens: first?.eval_count ?? first?.generation_token_count };
  }
  return { api: "openai.chat", params, result: chat(params.model, text, finish, usage) };
}
