const MOST_STRING = 64 * 1024;
const DEEPEST = 24;

// JSON for anything an app hands a model: long strings cut with a count, bytes as their size,
// cycles and very deep values marked, so one odd value can never fail a batch.
export function encode(value) {
  return json(value, new Set(), 0) ?? "null";
}

function json(value, stack, depth) {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value.length > MOST_STRING ? `${value.slice(0, MOST_STRING)}[cut ${value.length - MOST_STRING} characters]` : value);
    case "number": return Number.isFinite(value) ? String(value) : "null";
    case "boolean": return value ? "true" : "false";
    case "bigint": return JSON.stringify(String(value));
    case "object": break;
    default: return undefined;
  }
  if (value === null) return "null";
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `{"bytes":${value.byteLength}}`;
  if (typeof Blob !== "undefined" && value instanceof Blob) return `{"bytes":${value.size}}`;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "null" : JSON.stringify(value.toISOString());
  if (depth > DEEPEST) return '"[deep]"';
  if (stack.has(value)) return '"[circular]"';
  stack.add(value);
  let out;
  try {
    if (Array.isArray(value)) out = `[${value.map((v) => json(v, stack, depth + 1) ?? "null").join(",")}]`;
    else if (value instanceof Map) out = json(Object.fromEntries(value), stack, depth + 1);
    else if (value instanceof Set) out = json([...value], stack, depth + 1);
    else if (typeof value.toJSON === "function") out = json(value.toJSON(), stack, depth + 1);
    else {
      const parts = [];
      for (const k of Object.keys(value)) {
        const v = json(value[k], stack, depth + 1);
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
