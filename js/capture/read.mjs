import { readGrpc } from "./grpc.mjs";
import { modelInPath } from "./match.mjs";
import { cohere, completion, converseStream, eventStream, invokeStream } from "./protocols.mjs";

// A model call seen on the network, read back into what an SDK would have sent and received: the
// request's JSON is the params, the response's JSON is the result, and a stream's events are its
// chunks. shapes.mjs then reads them exactly as it reads a wrapped client's. Runs on the flush.

const zlib = () => globalThis.process?.getBuiltinModule?.("node:zlib");
const MOST_DECODED = 16 * 1024 * 1024;
const IMAGE = /^data:[\w/+.-]+;base64,/;

export function readHttp(call) {
  const h = call.http;
  if (call.api === "google.grpc") return grpc(call);
  const body = utf8(bytesOf(h.sent));
  const params = json(body);
  if (!params || typeof params !== "object" || !LOOKS[call.api]?.(params)) return null;
  const model = modelInPath(call.path);
  if (model && !params.model) params.model = model;
  const raw = decoded(bytesOf(h.got), h.encoding);
  const got = utf8(raw);
  if (h.status >= 400) return { params: strip(params), result: null, body, error: { name: "HTTPError", message: json(got)?.error?.message ?? json(got)?.message ?? (got.slice(0, 300) || `HTTP ${h.status}`), status: h.status } };
  const stream = h.type?.includes("event-stream") || h.type?.includes("eventstream") || h.type?.includes("ndjson") || params.stream === true || /(?::streamGenerateContent|:streamRawPredict|-stream|_stream)$/.test(call.path);
  const read = READ[call.api] ?? ((p, b) => ({ params: p, ...(stream ? { chunks: events(b) } : { result: json(b) }) }));
  return { ...read(strip(params), got, stream, raw, model), body };
}

// What a request said to the model, recognizable from its own fields.
const prompted = (p) => ["prompt", "inputs", "inputText", "message"].some((k) => typeof p[k] === "string") || Array.isArray(p.prompt);
const LOOKS = {
  "openai.chat": (p) => Array.isArray(p.messages),
  "openai.responses": (p) => typeof p.model === "string" && (typeof p.input === "string" || Array.isArray(p.input)),
  "anthropic.messages": (p) => Array.isArray(p.messages) && typeof p.max_tokens === "number",
  "google.generate": (p) => Array.isArray(p.contents),
  "ollama.chat": (p) => typeof p.model === "string" && Array.isArray(p.messages),
  "bedrock.converse": (p) => Array.isArray(p.messages),
  "bedrock.invoke": (p) => Array.isArray(p.messages) || prompted(p),
  "vertex.raw": (p) => Array.isArray(p.messages),
  "cohere.chat": (p) => Array.isArray(p.messages) || typeof p.message === "string",
  completion: (p) => Array.isArray(p.messages) || prompted(p),
};
const anthropicShaped = (p) => typeof p.anthropic_version === "string" || (typeof p.max_tokens === "number" && Array.isArray(p.messages) && !p.messages.some((m) => typeof m?.content === "string" && m.role === "system"));

const READ = {
  // Bedrock: Converse whole or streamed; InvokeModel in the body of whichever model it names.
  "bedrock.converse"(p, body, stream, raw) {
    return { params: p, result: stream ? converseStream(eventStream(raw)) : json(body) };
  },
  "bedrock.invoke"(p, body, stream, raw, model) {
    const chunks = stream ? invokeStream(eventStream(raw)) : null;
    if (anthropicShaped(p)) return { api: "anthropic.messages", params: p, ...(stream ? { chunks } : { result: json(body) }) };
    // Amazon Nova: Converse's own shape, its stream events keyed by type.
    if (Array.isArray(p.messages)) return { api: "bedrock.converse", params: p, result: stream ? converseStream(chunks.flatMap((c) => Object.entries(c).map(([type, payload]) => ({ type, payload })))) : json(body) };
    return completion(p, stream ? chunks.map((c) => JSON.stringify(c)).join("\n") : body, stream, model);
  },
  // Vertex's rawPredict carries the publisher's own body: Anthropic's, or an OpenAI-style one.
  "vertex.raw"(p, body, stream) {
    const api = anthropicShaped(p) ? "anthropic.messages" : "openai.chat";
    return { api, params: p, ...(stream ? { chunks: events(body) } : { result: json(body) }) };
  },
  "cohere.chat": (p, body, stream) => cohere(p, body, stream),
  completion(p, body, stream, raw, model) {
    if (Array.isArray(p.messages)) return { api: "openai.chat", params: p, ...(stream ? { chunks: events(body) } : { result: json(body) }) };
    return completion(p, body, stream, model);
  },
  "google.generate"(p, body, stream) {
    const params = googleParams(p);
    if (!stream) return { params, result: json(body) };
    const parsed = json(body);
    return { params, chunks: Array.isArray(parsed) ? parsed : events(body) };
  },
  // Ollama's own chat answers in lines of JSON; read as the OpenAI chat it stands beside.
  "ollama.chat"(p, body) {
    const lines = body.split("\n").map(json).filter((l) => l && typeof l === "object");
    if (!lines.length) return { api: "openai.chat", params: p, result: null };
    const last = lines.at(-1);
    const content = lines.map((l) => l.message?.content ?? "").join("");
    const tool_calls = lines.flatMap((l) => l.message?.tool_calls ?? []).map((t, i) => ({ id: `call_${i}`, type: "function", function: { name: t.function?.name, arguments: JSON.stringify(t.function?.arguments ?? {}) } }));
    const message = { role: "assistant", content, ...(tool_calls.length ? { tool_calls } : {}) };
    return { api: "openai.chat", params: p, result: { model: last.model ?? p.model, choices: [{ message, finish_reason: last.done_reason }], usage: { prompt_tokens: last.prompt_eval_count, completion_tokens: last.eval_count } } };
  },
};

// Google's REST body keeps its settings beside the contents; the SDK's shape nests them in config.
function googleParams(p) {
  const { contents, systemInstruction, generationConfig, tools, toolConfig, safetySettings, ...rest } = p;
  return { ...rest, contents, config: { ...generationConfig, systemInstruction, tools, toolConfig, safetySettings } };
}

// Gemini and Vertex over gRPC, read as the REST call it mirrors. gRPC answers HTTP 200 even when the
// call failed: its own status comes in the trailers.
function grpc(call) {
  const h = call.http;
  const read = readGrpc(call.path, bytesOf(h.sent), bytesOf(h.got), h.grpc, zlib());
  if (!read) return null;
  const params = googleParams(read.params);
  return { api: "google.generate", ...read, params, body: JSON.stringify(read.params) };
}

// The bytes kept, joined; strings as UTF-8. Plain Uint8Arrays, so it runs where Buffer does not.
const encoder = new TextEncoder();
const decoder = new TextDecoder();
function bytesOf(parts) {
  if (!parts?.length) return new Uint8Array(0);
  const arrays = parts.map((p) => (typeof p === "string" ? encoder.encode(p) : p));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.byteLength, 0));
  let at = 0;
  for (const a of arrays) { out.set(a, at); at += a.byteLength; }
  return out;
}
const utf8 = (bytes) => decoder.decode(bytes);

// Strings and bytes as one text, a character split across two of them read whole.
export const textOf = (parts) => (parts.every((p) => typeof p === "string") ? parts.join("") : utf8(bytesOf(parts)));

// Where the server compressed what it sent, decompressed, within a cap. Unreadable comes back empty.
function decoded(bytes, encoding) {
  const how = encoding?.toLowerCase();
  if (!how || how === "identity" || !bytes.byteLength) return bytes;
  const z = zlib();
  if (!z) return new Uint8Array(0);
  const opts = { maxOutputLength: MOST_DECODED, finishFlush: z.constants.Z_SYNC_FLUSH };
  try {
    if (how === "gzip" || how === "x-gzip") return new Uint8Array(z.gunzipSync(bytes, opts));
    if (how === "deflate") return new Uint8Array(z.inflateSync(bytes, opts));
    if (how === "br") return new Uint8Array(z.brotliDecompressSync(bytes, { maxOutputLength: MOST_DECODED }));
    if (how === "zstd" && z.zstdDecompressSync) return new Uint8Array(z.zstdDecompressSync(bytes, { maxOutputLength: MOST_DECODED }));
  } catch {}
  return new Uint8Array(0);
}

export function json(s) {
  if (typeof s !== "string" || !s) return null;
  try { return JSON.parse(s); } catch { return null; }
}

// Server-sent events: each event's data lines joined; a closing [DONE] and anything unparsable left out.
export function events(body) {
  const out = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    let data = "";
    for (const line of block.split(/\r?\n/)) if (line.startsWith("data:")) data += (data ? "\n" : "") + line.slice(line[5] === " " ? 6 : 5);
    if (!data || data === "[DONE]") continue;
    const e = json(data);
    if (e !== null) out.push(e);
  }
  return out;
}

// Images and audio sent inline go out as their size, never their bytes.
function strip(value, key) {
  if (typeof value === "string") {
    if (value.length > 2048 && (IMAGE.test(value) || (key === "data" && /^[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 2048))))) return `[inline ${Math.round((value.length * 3) / 4 / 1024)} KB]`;
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => strip(v));
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value)) out[k] = strip(value[k], k);
    return out;
  }
  return value;
}
