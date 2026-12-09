// Gemini and Vertex over gRPC (Google's own clients: google-cloud-aiplatform, google-generativeai,
// @google-ai/generativelanguage), read from their protobuf bytes into the JSON their REST twins
// carry. Field numbers are Google's published ones; the two APIs number the same messages apart.

const FINISH_GEMINI = [, "STOP", "MAX_TOKENS", "SAFETY", "RECITATION", "OTHER", "LANGUAGE", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "MALFORMED_FUNCTION_CALL", "IMAGE_SAFETY", "UNEXPECTED_TOOL_CALL", "TOO_MANY_TOOL_CALLS", "IMAGE_PROHIBITED_CONTENT", "IMAGE_OTHER", "NO_IMAGE", "IMAGE_RECITATION"];
const FINISH_VERTEX = [, "STOP", "MAX_TOKENS", "SAFETY", "RECITATION", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "MALFORMED_FUNCTION_CALL", "MODEL_ARMOR"];

// Field number: [name, kind, repeated]. A kind is "string", "bool", "number", "bytes", "Struct", an
// enum's names, or another message of the same API.
const SHARED = {
  Call: { 1: ["name", "string"], 2: ["args", "Struct"], 3: ["id", "string"] },
  Response: { 1: ["name", "string"], 2: ["response", "Struct"], 3: ["id", "string"] },
  Tool: { 1: ["functionDeclarations", "Declaration", true] },
  Declaration: { 1: ["name", "string"], 2: ["description", "string"] },
  Blob: { 1: ["mimeType", "string"], 2: ["data", "bytes"] },
  File: { 1: ["mimeType", "string"], 2: ["fileUri", "string"] },
};
const GEMINI = {
  ...SHARED,
  request: { 1: ["model", "string"], 2: ["contents", "Content", true], 4: ["generationConfig", "Config"], 5: ["tools", "Tool", true], 8: ["systemInstruction", "Content"] },
  response: { 1: ["candidates", "Candidate", true], 3: ["usageMetadata", "Usage"], 4: ["modelVersion", "string"] },
  Content: { 1: ["parts", "Part", true], 2: ["role", "string"] },
  Part: { 2: ["text", "string"], 3: ["inlineData", "Blob"], 4: ["functionCall", "Call"], 5: ["functionResponse", "Response"], 6: ["fileData", "File"], 11: ["thought", "bool"] },
  Candidate: { 1: ["content", "Content"], 2: ["finishReason", FINISH_GEMINI], 3: ["index", "number"] },
  Config: { 1: ["candidateCount", "number"], 2: ["stopSequences", "string", true], 4: ["maxOutputTokens", "number"], 5: ["temperature", "number"], 6: ["topP", "number"], 7: ["topK", "number"], 8: ["seed", "number"] },
  Usage: { 1: ["promptTokenCount", "number"], 2: ["candidatesTokenCount", "number"], 3: ["totalTokenCount", "number"], 4: ["cachedContentTokenCount", "number"], 10: ["thoughtsTokenCount", "number"] },
};
const VERTEX = {
  ...SHARED,
  request: { 5: ["model", "string"], 2: ["contents", "Content", true], 4: ["generationConfig", "Config"], 6: ["tools", "Tool", true], 8: ["systemInstruction", "Content"] },
  response: { 2: ["candidates", "Candidate", true], 4: ["usageMetadata", "Usage"], 11: ["modelVersion", "string"] },
  Content: { 1: ["role", "string"], 2: ["parts", "Part", true] },
  Part: { 1: ["text", "string"], 2: ["inlineData", "Blob"], 3: ["fileData", "File"], 5: ["functionCall", "Call"], 6: ["functionResponse", "Response"], 10: ["thought", "bool"] },
  Candidate: { 1: ["index", "number"], 2: ["content", "Content"], 3: ["finishReason", FINISH_VERTEX] },
  Config: { 1: ["temperature", "number"], 2: ["topP", "number"], 3: ["topK", "number"], 4: ["candidateCount", "number"], 5: ["maxOutputTokens", "number"], 6: ["stopSequences", "string", true], 12: ["seed", "number"] },
  Usage: { 1: ["promptTokenCount", "number"], 2: ["candidatesTokenCount", "number"], 3: ["totalTokenCount", "number"], 5: ["cachedContentTokenCount", "number"], 14: ["thoughtsTokenCount", "number"] },
};

const MOST_DEPTH = 64;
const decoder = new TextDecoder();

// A call's request and its answer, in the REST body's shape; null when the bytes do not read.
export function readGrpc(path, sent, got, status, zlib) {
  const schema = path.includes(".aiplatform.") ? VERTEX : GEMINI;
  const request = frames(sent, zlib)[0];
  const params = request && message(request, schema, "request");
  if (!params || !Array.isArray(params.contents)) return null;
  const named = typeof params.model === "string" ? params.model.lastIndexOf("models/") : -1;
  if (named >= 0) params.model = params.model.slice(named + 7);
  if (status?.code && status.code !== "0") return { params, error: { name: "GrpcError", message: status.message || `gRPC status ${status.code}`, code: Number(status.code) } };
  const answers = frames(got, zlib).map((m) => message(m, schema, "response")).filter(Boolean);
  return path.endsWith("/StreamGenerateContent") ? { params, chunks: answers } : { params, result: answers[0] ?? null };
}

// gRPC's framing: a compressed flag, a four-byte length, the message. A compressed message is inflated
// by whichever of gzip and deflate reads it.
export function frames(bytes, zlib) {
  const out = [];
  for (let at = 0; at + 5 <= bytes.byteLength;) {
    const length = ((bytes[at + 1] << 24) | (bytes[at + 2] << 16) | (bytes[at + 3] << 8) | bytes[at + 4]) >>> 0;
    const body = bytes.subarray(at + 5, at + 5 + length);
    if (body.byteLength < length) break;
    if (bytes[at] === 0) out.push(body);
    else if (zlib) for (const inflate of [zlib.gunzipSync, zlib.inflateSync]) try { out.push(new Uint8Array(inflate(body))); break; } catch {}
    at += 5 + length;
  }
  return out;
}

// One message read by its schema; fields the schema does not name are skipped. Null when malformed.
export function message(bytes, schema, type, depth = 0) {
  try { return fields(bytes, 0, bytes.byteLength, schema, type, depth); } catch { return null; }
}

function fields(bytes, start, end, schema, type, depth) {
  if (depth > MOST_DEPTH) throw new RangeError("nested too deep");
  const spec = schema[type];
  const out = {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = start; at < end;) {
    const [tag, next] = varint(bytes, at, end);
    const wire = tag % 8;
    const field = spec[Math.floor(tag / 8)];
    let value;
    at = next;
    if (wire === 0) [value, at] = varint(bytes, at, end);
    else if (wire === 1) { if (at + 8 > end) throw new RangeError("cut short"); value = view.getFloat64(at, true); at += 8; }
    else if (wire === 5) { if (at + 4 > end) throw new RangeError("cut short"); value = Number(view.getFloat32(at, true).toPrecision(7)); at += 4; }
    else if (wire === 2) {
      const [length, from] = varint(bytes, at, end);
      if (from + length > end) throw new RangeError("cut short");
      value = field && read(bytes, from, from + length, schema, field[1], depth);
      at = from + length;
    } else throw new RangeError(`wire type ${wire}`);
    if (!field || value === undefined) continue;
    const [name, kind, repeated] = field;
    if (Array.isArray(kind)) value = kind[value] ?? String(value);
    else if (kind === "bool") value = value !== 0;
    if (repeated) (out[name] ??= []).push(value);
    else out[name] = value;
  }
  return out;
}

function read(bytes, start, end, schema, kind, depth) {
  if (kind === "string") return decoder.decode(bytes.subarray(start, end));
  if (kind === "bytes") return `[inline ${Math.round((end - start) / 1024)} KB]`;
  if (kind === "Struct") return json(fields(bytes, start, end, STRUCT, "S", depth + 1), "S");
  return schema[kind] ? fields(bytes, start, end, schema, kind, depth + 1) : undefined;
}

// google.protobuf.Struct (S), Value (V) and ListValue (L), as the JSON they stand for.
const STRUCT = { S: { 1: ["fields", "E", true] }, E: { 1: ["key", "string"], 2: ["value", "V"] }, V: { 1: ["null", "number"], 2: ["number", "number"], 3: ["string", "string"], 4: ["bool", "bool"], 5: ["struct", "S"], 6: ["list", "L"] }, L: { 1: ["values", "V", true] } };

function json(v, type) {
  if (type === "S") return Object.fromEntries((v.fields ?? []).map((e) => [e.key ?? "", json(e.value ?? {}, "V")]));
  if (type === "L") return (v.values ?? []).map((x) => json(x, "V"));
  if ("struct" in v) return json(v.struct, "S");
  if ("list" in v) return json(v.list, "L");
  if ("string" in v) return v.string;
  if ("number" in v) return v.number;
  if ("bool" in v) return v.bool;
  return null;
}

// A varint as a number: exact to 2^53, which every count and tag here stays under.
function varint(bytes, at, end) {
  let value = 0;
  for (let shift = 1, i = 0; i < 10; i++, shift *= 128) {
    if (at >= end) throw new RangeError("cut short");
    const b = bytes[at++];
    value += (b & 127) * shift;
    if (b < 128) return [value, at];
  }
  throw new RangeError("varint too long");
}
