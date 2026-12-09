import { release } from "./capture/budget.mjs";
import { readHttp, textOf } from "./capture/read.mjs";
import { readRealtime } from "./capture/realtime.mjs";
import { encode } from "./encode.mjs";
import { deliveredText, fromBody, gist, plain } from "./infer.mjs";

// A finished turn in the format /v1/turns reads. This runs on the background flush, never in a
// request: streamed chunks are put back together here, each provider's call is read into one shape,
// tool calls are taken from the model's own messages, and a message already sent earlier in the
// turn is counted, not sent again.

const ms = (t) => (t == null ? null : Math.round(t));
const json = (text) => { try { return JSON.parse(text); } catch { return text; } };
const omit = (o, keys) => Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => !keys.includes(k) && typeof v !== "function"));
const listOf = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const system = (s) => (s == null || s === "" ? [] : [{ role: "system", content: s }]);

export function shape(turn) {
  const calls = [];
  const said = [];
  const texts = [];
  const bodies = [];
  const tools = new Map();
  let previous = [];
  for (const raw of turn.calls ?? []) {
    const call = raw.http !== undefined ? fromHttp(raw) : raw.events !== undefined ? fromRealtime(raw) : raw;
    if (!call) continue;
    let read;
    try { read = READ[call.api](call.params ?? {}, call.chunks ? REDUCE[call.api](call.chunks) : call.result); } catch { continue; }
    for (const r of read.results) {
      const t = tools.get(r.id);
      if (t && t.returned === null) Object.assign(t, { result: r.result, error: r.error ?? null, returned: ms(call.start) });
    }
    for (const q of read.requested) tools.set(q.id, { id: q.id, name: q.name, arguments: q.arguments, result: null, error: null, requested: ms(call.end), returned: null });
    // An SDK's retry of a call that failed is the same call, sent again.
    let retries;
    if (call.body !== undefined && bodies.at(-1) === call.body && calls.at(-1)?.error) {
      retries = (calls.at(-1).retries ?? 0) + 1;
      for (const list of [calls, said, texts, bodies]) list.pop();
      previous = said.at(-1) ?? [];
    }
    const prior = shared(previous, read.messages);
    previous = read.messages;
    calls.push({
      provider: call.provider, host: call.host, model: read.model, settings: read.settings,
      ...(prior ? { prior } : {}), messages: read.messages.slice(prior), tools: read.tools ?? [], output: read.output,
      usage: read.usage, start: ms(call.start), first_token: ms(call.first), end: ms(call.end), finish: read.finish ?? null, error: problem(call.error),
      ...(retries ? { retries } : {}),
    });
    said.push(read.messages);
    texts.push(plain(read.output));
    bodies.push(call.body);
  }
  const out = {
    id: turn.id, conversation: turn.conversation, user: turn.user, start: ms(turn.start), end: ms(turn.finish),
    input: turn.input, output: turn.output, error: problem(turn.error), properties: turn.properties, release: turn.release, replay: turn.replay, visit: turn.visit,
    calls, tool_calls: [...tools.values()],
  };
  return turn.auto ? inferred(out, turn, said, texts) : out;
}

// A turn Cortad opened itself: the call that answered the person, what they said and received, and
// for a conversation the app did not name, the words that let Cortad join it to the turns around it.
function inferred(out, turn, said, texts) {
  // Ids the request's JSON body carried, where nothing earlier named them.
  if (turn.body && (!turn.conversation || !turn.user)) {
    const found = fromBody(turn.body);
    if (!turn.conversation && found.conversation) Object.assign(turn, { conversation: found.conversation, conversation_source: "request" });
    if (!turn.user && found.user) Object.assign(turn, { user: found.user, user_source: "body" });
    out.conversation = turn.conversation;
  }
  const delivered = turn.delivered ? deliveredText(turn.delivered.type, joined(turn.delivered.parts)) : "";
  const primary = primaryOf(texts, delivered, said);
  const messages = said[primary] ?? [];
  Object.assign(out, {
    input: out.input ?? personSaid(messages),
    output: out.output ?? (delivered || texts[primary] || undefined),
    primary: calls(out) ? primary : undefined,
    delivered: delivered ? { type: turn.delivered.type, text: delivered } : undefined,
    status: turn.status, aborted: turn.aborted,
    spans: turn.spans?.map((s) => ({ ...s, start: ms(s.start), end: ms(s.end) })),
    user_source: turn.user ? turn.user_source : undefined,
    conversation_source: turn.conversation ? turn.conversation_source : "inferred",
  });
  if (!turn.conversation) {
    const replies = messages.filter((m) => m?.role === "assistant" || m?.role === "model").map((m) => gist(plain(m.content ?? m.parts)));
    out.gists = { links: [...new Set(replies.filter(Boolean))].slice(-40), answers: [...new Set([gist(texts[primary]), gist(delivered)].filter(Boolean))] };
  }
  return out;
}

const calls = (out) => out.calls.length > 0;

const joined = textOf;

// The call whose answer reached the person; failing that, the one that read the most of the
// conversation. A router, title or moderation call never stands for the turn.
function primaryOf(texts, delivered, said) {
  const d = gist(delivered);
  if (d) {
    for (let i = texts.length - 1; i >= 0; i--) {
      const g = gist(texts[i]);
      if (g && (d.startsWith(g.slice(0, 60)) || g.startsWith(d.slice(0, 60)))) return i;
    }
  }
  let best = -1;
  for (let i = 0; i < texts.length; i++) if (texts[i] && (best < 0 || said[i].length >= said[best].length)) best = i;
  return best < 0 ? texts.length - 1 : best;
}

// What the person said: the last message of theirs that is words, not a tool's result.
const TOOL_RESULT = new Set(["tool_result", "function_call_output", "tool-result", "toolResult"]);
function personSaid(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    const content = m.content ?? m.parts;
    if (Array.isArray(content) && content.length && content.every((b) => TOOL_RESULT.has(b?.type) || b?.toolResult || b?.functionResponse)) continue;
    const text = plain(content);
    if (text) return text;
  }
  return undefined;
}

// A realtime answer, read from its socket's events.
function fromRealtime(raw) {
  let r = null;
  try { r = readRealtime(raw); } catch {}
  return r && { provider: raw.provider, host: raw.host, api: r.api, params: r.params, result: r.result, start: raw.start, end: raw.end };
}

// A model call seen on the network, as the SDK hooks would have recorded it. Its bytes go back to the
// budget whether or not it reads as a model call.
function fromHttp(raw) {
  let r = null;
  try { r = raw.http ? readHttp(raw) : null; } catch {}
  release(raw);
  if (!r) return null;
  return { provider: raw.provider, host: raw.host, api: r.api ?? raw.api, params: r.params, result: r.result, chunks: r.chunks, start: raw.start, first: raw.first, end: raw.end, error: raw.error ?? r.error, body: r.body };
}

// How many leading messages this call shares with the one before it in the same turn. Identity
// settles almost every comparison; content is compared only where identity fails.
function shared(before, now) {
  let k = 0;
  while (k < before.length && k < now.length && (before[k] === now[k] || encode(before[k]) === encode(now[k]))) k++;
  return k;
}

function problem(e) {
  if (e == null) return null;
  if (typeof e !== "object") return { message: String(e) };
  const status = e.status ?? e.statusCode;
  return { name: e.name, message: e.message != null ? String(e.message) : status ? `HTTP ${status}` : String(e), status };
}

const READ = {
  "openai.chat"(p, r) {
    const output = (r?.choices ?? []).map((c) => c.message);
    const u = r?.usage ?? {};
    return {
      model: r?.model ?? p.model, settings: omit(p, ["messages", "tools", "functions", "model", "stream", "stream_options"]),
      messages: listOf(p.messages), tools: p.tools ?? p.functions, output,
      usage: { input: u.prompt_tokens, output: u.completion_tokens, cached: u.prompt_tokens_details?.cached_tokens, reasoning: u.completion_tokens_details?.reasoning_tokens },
      finish: r?.choices?.[0]?.finish_reason,
      requested: output.flatMap((m) => m?.tool_calls ?? []).map((t) => ({ id: t.id, name: t.function?.name, arguments: json(t.function?.arguments) })),
      results: listOf(p.messages).filter((m) => m?.role === "tool").map((m) => ({ id: m.tool_call_id, result: m.content })),
    };
  },
  "openai.responses"(p, r) {
    const input = typeof p.input === "string" ? [{ role: "user", content: p.input }] : listOf(p.input);
    const output = r?.output ?? [];
    const u = r?.usage ?? {};
    return {
      model: r?.model ?? p.model, settings: omit(p, ["input", "instructions", "tools", "model", "stream"]),
      messages: [...system(p.instructions), ...input], tools: p.tools, output,
      usage: { input: u.input_tokens, output: u.output_tokens, cached: u.input_tokens_details?.cached_tokens, reasoning: u.output_tokens_details?.reasoning_tokens },
      finish: r?.incomplete_details?.reason ?? r?.status,
      requested: output.filter((i) => i?.type === "function_call").map((i) => ({ id: i.call_id, name: i.name, arguments: json(i.arguments) })),
      results: input.filter((i) => i?.type === "function_call_output").map((i) => ({ id: i.call_id, result: i.output })),
    };
  },
  "anthropic.messages"(p, r) {
    const content = r?.content ?? [];
    const u = r?.usage ?? {};
    const blocks = listOf(p.messages).filter((m) => m?.role === "user" && Array.isArray(m.content)).flatMap((m) => m.content);
    return {
      model: r?.model ?? p.model, settings: omit(p, ["messages", "system", "tools", "model", "stream"]),
      messages: [...system(p.system), ...listOf(p.messages)], tools: p.tools, output: r ? [{ role: "assistant", content }] : [],
      usage: { input: sum(u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens), output: u.output_tokens, cached: u.cache_read_input_tokens, reasoning: undefined },
      finish: r?.stop_reason,
      requested: content.filter((b) => b?.type === "tool_use").map((b) => ({ id: b.id, name: b.name, arguments: b.input })),
      results: blocks.filter((b) => b?.type === "tool_result").map((b) => ({ id: b.tool_use_id, result: b.content, error: b.is_error ? b.content : null })),
    };
  },
  "google.generate"(p, r) {
    const config = p.config ?? {};
    const contents = typeof p.contents === "string" ? [{ role: "user", parts: [{ text: p.contents }] }] : listOf(p.contents);
    const output = (r?.candidates ?? []).slice(0, 1).map((c) => c.content);
    const u = r?.usageMetadata ?? {};
    const parts = (list) => list.flatMap((c) => c?.parts ?? []);
    return {
      model: r?.modelVersion ?? p.model, settings: omit(config, ["tools", "systemInstruction", "abortSignal", "httpOptions"]),
      messages: [...system(config.systemInstruction), ...contents], tools: config.tools, output,
      usage: { input: u.promptTokenCount, output: u.candidatesTokenCount, cached: u.cachedContentTokenCount, reasoning: u.thoughtsTokenCount },
      finish: r?.candidates?.[0]?.finishReason,
      requested: parts(output).filter((x) => x.functionCall).map(({ functionCall: f }) => ({ id: f.id ?? f.name, name: f.name, arguments: f.args })),
      results: parts(contents).filter((x) => x.functionResponse).map(({ functionResponse: f }) => ({ id: f.id ?? f.name, result: f.response })),
    };
  },
  // Bedrock's Converse: content blocks of text, toolUse and toolResult, system beside the messages.
  "bedrock.converse"(p, r) {
    const blocks = (m) => (Array.isArray(m?.content) ? m.content : []);
    const output = r?.output?.message ? [r.output.message] : [];
    const u = r?.usage ?? {};
    return {
      model: p.model, settings: { ...p.inferenceConfig, ...p.additionalModelRequestFields },
      messages: [...system(plain(p.system)), ...listOf(p.messages)], tools: p.toolConfig?.tools, output,
      usage: { input: u.inputTokens, output: u.outputTokens, cached: u.cacheReadInputTokens, reasoning: undefined },
      finish: r?.stopReason,
      requested: output.flatMap(blocks).filter((b) => b.toolUse).map(({ toolUse: t }) => ({ id: t.toolUseId, name: t.name, arguments: t.input })),
      results: listOf(p.messages).flatMap(blocks).filter((b) => b.toolResult).map(({ toolResult: t }) => ({ id: t.toolUseId, result: t.content, error: t.status === "error" ? t.content : null })),
    };
  },
  ai(p, r) {
    const content = r?.content ?? [];
    const u = r?.usage ?? {};
    const parts = listOf(p.messages).filter((m) => m?.role === "tool" && Array.isArray(m.content)).flatMap((m) => m.content);
    return {
      model: p.model, settings: p.settings,
      messages: [...system(p.instructions), ...listOf(p.messages)], tools: p.tools, output: r ? [{ role: "assistant", content }] : [],
      usage: { input: u.inputTokens, output: u.outputTokens, cached: u.inputTokenDetails?.cacheReadTokens, reasoning: u.outputTokenDetails?.reasoningTokens },
      finish: r?.finishReason,
      requested: content.filter((c) => c?.type === "tool-call").map((c) => ({ id: c.toolCallId, name: c.toolName, arguments: c.input })),
      results: parts.filter((c) => c?.type === "tool-result").map((c) => ({ id: c.toolCallId, result: c.output })),
    };
  },
};

function sum(...n) {
  return n.some((x) => typeof x === "number") ? n.reduce((a, x) => a + (x ?? 0), 0) : undefined;
}

// Streams back into the single response the provider would have returned.
const REDUCE = {
  "openai.chat"(chunks) {
    const message = { role: "assistant", content: "" };
    const calls = [];
    let model, usage, finish;
    for (const c of chunks) {
      model ??= c.model;
      if (c.usage) usage = c.usage;
      const choice = c.choices?.find((x) => (x.index ?? 0) === 0);
      if (!choice) continue;
      const d = choice.delta ?? {};
      if (d.content) message.content += d.content;
      if (d.refusal) message.refusal = (message.refusal ?? "") + d.refusal;
      for (const t of d.tool_calls ?? []) {
        const slot = (calls[t.index ?? 0] ??= { id: t.id, type: "function", function: { name: "", arguments: "" } });
        if (t.id) slot.id = t.id;
        if (t.function?.name) slot.function.name += t.function.name;
        if (t.function?.arguments) slot.function.arguments += t.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    if (calls.length) message.tool_calls = calls.filter(Boolean);
    return { model, usage, choices: [{ message, finish_reason: finish }] };
  },
  "openai.responses"(events) {
    return events.findLast((e) => ["response.completed", "response.incomplete", "response.failed"].includes(e?.type))?.response;
  },
  "anthropic.messages"(events) {
    let message;
    for (const e of events) {
      if (e?.type === "message_start") message = { ...e.message, content: [] };
      if (!message) continue;
      if (e.type === "content_block_start") message.content[e.index] = { ...e.content_block };
      else if (e.type === "content_block_delta") delta(message.content[e.index], e.delta);
      else if (e.type === "message_delta") { Object.assign(message, e.delta); message.usage = { ...message.usage, ...e.usage }; }
    }
    for (const b of message?.content ?? []) if (b && "json" in b) { b.input = json(b.json); delete b.json; }
    return message;
  },
  "google.generate"(chunks) {
    const parts = [];
    let model, usage, finish;
    for (const c of chunks) {
      model ??= c.modelVersion;
      if (c.usageMetadata) usage = c.usageMetadata;
      const candidate = c.candidates?.[0];
      if (candidate?.finishReason) finish = candidate.finishReason;
      for (const part of candidate?.content?.parts ?? []) {
        const last = parts.at(-1);
        if (typeof part.text === "string" && typeof last?.text === "string" && Object.keys(part).length === Object.keys(last).length && !!part.thought === !!last.thought) last.text += part.text;
        else parts.push({ ...part });
      }
    }
    return { modelVersion: model, usageMetadata: usage, candidates: [{ content: { role: "model", parts }, finishReason: finish }] };
  },
};

function delta(block, d) {
  if (!block || !d) return;
  if (d.type === "text_delta") block.text = (block.text ?? "") + d.text;
  else if (d.type === "input_json_delta") block.json = (block.json ?? "") + d.partial_json;
  else if (d.type === "thinking_delta") block.thinking = (block.thinking ?? "") + d.thinking;
  else if (d.type === "signature_delta") block.signature = d.signature;
  else if (d.type === "citations_delta") (block.citations ??= []).push(d.citation);
}
