import { emails } from "./pii.mjs";

const MOST_STRING = 64 * 1024;
const DEEPEST = 24;

// Ids, digests and names a mask leaves as they are, but for an email address in one; every other string
// a turn carries is words. A name keeps a string or a list of strings, never what an object under it
// holds, and `user` is the person's digest on the turn itself alone: inside what the app sent a model it
// is words like any other.
const KEEP = new Set(["id", "conversation", "links", "answers", "release", "replay", "visit", "model", "provider", "host", "sdk", "role", "type", "finish", "user_source", "conversation_source", "method", "kind", "turn", "name", "tool_call_id", "tool_use_id", "call_id", "toolUseId", "mask"]);

// JSON for anything an app hands a model: long strings cut with a count, bytes as their size,
// cycles and very deep values marked, so one odd value can never fail a batch. clean, when given,
// rewrites each string of words on the way (the mask Deming applies before anything leaves); its
// `kept` masks a kept name's value instead of emails, and its `under(key)`, when it gives one, masks
// everything under that key.
const words = (v) => typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"));
const kept = (key, value, depth) => words(value) && (KEEP.has(key) || (key === "user" && depth === 0));

export function encode(value, clean) {
  return json(value, new Set(), 0, clean) ?? "null";
}

function json(value, stack, depth, clean) {
  switch (typeof value) {
    case "string": {
      const cut = value.length > MOST_STRING ? `${value.slice(0, MOST_STRING)}[cut ${value.length - MOST_STRING} characters]` : value;
      return JSON.stringify(clean ? clean(cut) : cut);
    }
    case "number": return clean?.whole ? JSON.stringify(clean(String(value))) : Number.isFinite(value) ? String(value) : "null";
    case "boolean": return value ? "true" : "false";
    case "bigint": return JSON.stringify(clean?.whole ? clean(String(value)) : String(value));
    case "object": break;
    default: return undefined;
  }
  if (value === null) return "null";
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `{"bytes":${value.byteLength}}`;
  if (typeof Blob !== "undefined" && value instanceof Blob) return `{"bytes":${value.size}}`;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "null" : JSON.stringify(clean ? clean(value.toISOString()) : value.toISOString());
  if (depth > DEEPEST) return '"[deep]"';
  if (stack.has(value)) return '"[circular]"';
  stack.add(value);
  let out;
  try {
    if (Array.isArray(value)) out = `[${value.map((v) => json(v, stack, depth + 1, clean) ?? "null").join(",")}]`;
    else if (value instanceof Map) out = json(Object.fromEntries(value), stack, depth + 1, clean);
    else if (value instanceof Set) out = json([...value], stack, depth + 1, clean);
    else if (typeof value.toJSON === "function") out = json(value.toJSON(), stack, depth + 1, clean);
    else {
      const parts = [];
      for (const k of Object.keys(value)) {
        const v = json(value[k], stack, depth + 1, clean && (kept(k, value[k], depth) ? clean.kept ?? emails : clean.under?.(k) ?? clean));
        if (v !== undefined) parts.push(`${JSON.stringify(k)}:${v}`);
      }
      out = `{${parts.join(",")}}`;
    }
  } catch {
    out = '"[unreadable]"';
  }
  stack.delete(value);
  return out;
}
