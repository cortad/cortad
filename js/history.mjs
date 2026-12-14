import { createInterface } from "node:readline";
import { Stop, post } from "./api.mjs";
import { cleaner } from "./health.mjs";
import { digester } from "./wire.mjs";
import { mask } from "./masking.mjs";

// send-history: the app's past conversations, read as JSON lines from the agent's export and sent in
// parts as each fills, so a large export streams. The conversation and person ids leave as the digests
// the app's own turns carry, keyed with its API key, and every text is masked as the preview is: for
// secrets, and with CORTAD_MASK=health as the app's own turns are. The export keeps each conversation's
// lines together; Cortad keeps each conversation once, so running a cut-short send again resumes it.

const PART_CONVERSATIONS = 500;
const PART_BYTES = 900_000;
const MOST_MESSAGES = 200;
const MOST_TEXT = 8_000;
const ROLES = new Set(["user", "assistant"]);

// A database's own way of writing a time: ISO 8601 with a T or a space, any fraction, and Z or an
// offset; one with no zone is read as UTC. Or milliseconds since 1970. Python reads it the same.
const TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

const zoneMinutes = (zone) => {
  const [, sign, h, m = "0"] = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone) ?? [, "+", "0"];
  return (sign === "-" ? -1 : 1) * (Number(h) * 60 + Number(m));
};

export function timeOf(v) {
  if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? new Date(v).toISOString() : null;
  const m = typeof v === "string" ? TIME.exec(v.trim()) : null;
  if (!m) return null;
  const [, y, mo, d, h, mi, s = "0", frac = "0", zone = "Z"] = m;
  const wall = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, Number(frac.padEnd(3, "0").slice(0, 3))));
  const real = wall.getUTCFullYear() === +y && wall.getUTCMonth() === +mo - 1 && wall.getUTCDate() === +d && wall.getUTCHours() === +h && wall.getUTCMinutes() === +mi && wall.getUTCSeconds() === +s;
  const ms = wall.getTime() - zoneMinutes(zone) * 60_000;
  return real && ms >= 0 ? new Date(ms).toISOString() : null;
}
const named = (v) => (typeof v === "string" && v !== "") || Number.isFinite(v) ? String(v) : null;

// One export line as a message, or null for a line that is not one.
export function messageOf(line) {
  let m;
  try { m = JSON.parse(line); } catch { return null; }
  const conversation = named(m?.conversation);
  const at = timeOf(m?.at);
  if (!conversation || !ROLES.has(m.role) || typeof m.text !== "string" || !m.text.trim() || !at) return null;
  return { conversation, user: named(m.user), role: m.role, text: m.text, at };
}

const REDACTED = /\[redacted:/g;
const redactions = (text) => text.match(REDACTED)?.length ?? 0;

// Every conversation in the export, in its order, each once its last line has been read.
async function* conversationsOf(input, tally, health) {
  const clean = health ? cleaner(true) : null;
  const seen = new Set();
  let open = null;
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const m = messageOf(line);
    if (!m) { tally.skipped++; continue; }
    if (open?.conversation !== m.conversation) {
      if (open) yield open;
      if (seen.has(m.conversation)) throw new Stop("historyOrder", { id: m.conversation });
      seen.add(m.conversation);
      open = { conversation: m.conversation, user: m.user, messages: [] };
    }
    const { text: kept, found } = mask(m.text);
    const text = clean ? clean(kept) : kept;
    tally.masked += found.length;
    if (clean) tally.health += redactions(text) - redactions(kept);
    tally.messages++;
    tally.from = tally.from && tally.from < m.at ? tally.from : m.at;
    tally.to = tally.to && tally.to > m.at ? tally.to : m.at;
    open.user ??= m.user;
    open.messages.push({ role: m.role, text: text.slice(0, MOST_TEXT), at: m.at });
  }
  if (open) yield open;
}

const wire = async (c, digest) => ({ id: await digest("conversation", c.conversation), ...(c.user ? { user: await digest("user", c.user) } : {}), messages: c.messages.slice(-MOST_MESSAGES) });

// health: CORTAD_MASK is set, so every text is masked for health too.
export async function previewHistory(input, health = false) {
  const tally = { messages: 0, masked: 0, health: 0, skipped: 0 };
  let conversations = 0;
  let first = null;
  for await (const c of conversationsOf(input, tally, health)) {
    conversations++;
    first ??= c;
  }
  return { ...tally, conversations, first };
}

// key: the app's CORTAD_API_KEY, so each id is the digest the app's own turns carry.
export async function sendHistory(input, session, key, health = false) {
  const digest = digester(key);
  const tally = { messages: 0, masked: 0, health: 0, skipped: 0 };
  const sent = { taken: 0, already: 0, over: 0, ours: 0, old: 0, conversations: 0, full: false };
  let part = [];
  let bytes = 0;
  const flush = async () => {
    if (!part.length) return;
    const answer = await post(session.api, "/v1/history", { source: "database", conversations: part }, session.session);
    for (const k of ["taken", "already", "over", "ours", "old"]) sent[k] += answer[k] ?? 0;
    sent.full = answer.left === 0;
    part = [];
    bytes = 0;
  };
  for await (const c of conversationsOf(input, tally, health)) {
    sent.conversations++;
    const w = await wire(c, digest);
    const size = JSON.stringify(w).length;
    if (part.length >= PART_CONVERSATIONS || bytes + size > PART_BYTES) await flush();
    if (sent.full) break;
    part.push(w);
    bytes += size;
  }
  if (!sent.full) await flush();
  if (!sent.conversations) throw new Stop("historyEmpty");
  return { ...tally, ...sent };
}
