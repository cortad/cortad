import { textOf } from "./capture/read.mjs";

// What a request shows about who is talking and in which conversation, read when the response closes
// from what the app's own framework already parsed (Express, Koa and most others leave it on req).
// The incoming stream itself is never read. And, on the flush, the answer the person received, read
// back from what the app sent them.

const MOST_ID = 200;
const CONVERSATION = ["conversationId", "conversation_id", "sessionId", "session_id", "chatId", "chat_id", "threadId", "thread_id", "convoId", "convo_id"];
const IN_PATH = /\/(?:chats?|conversations?|threads?|sessions?|convos?)\/([A-Za-z0-9_-]{8,128})(?:\/|$)/;
const NOT_TEXT = /reason|think|tool|status|progress|title|citation|image|widget|step|search|meta|error|ping|start|usage/i;
const TEXT_KEYS = ["delta", "content", "text", "token", "message", "answer", "response", "output", "reply", "chunk"];
const MOST_TEXT = 32 * 1024;

const id = (v) => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v !== "" && v.length <= MOST_ID);
const firstId = (...vs) => vs.find(id);

export function personOf(req) {
  const u = req.user ?? req.auth ?? req.session?.user;
  const fromUser = u && typeof u === "object" ? firstId(u.id, u._id?.toString?.(), u.userId, u.user_id, u.sub, u.uid) : u;
  if (id(fromUser)) return { value: String(fromUser), source: "request" };
  const h = req.headers ?? {};
  if (id(h["x-user-id"])) return { value: h["x-user-id"], source: "header" };
  const b = req.body;
  const fromBody = b && typeof b === "object" ? firstId(b.userId, b.user_id, typeof b.user === "string" ? b.user : undefined) : undefined;
  if (id(fromBody)) return { value: String(fromBody), source: "body" };
  const sub = tokenSubject(h.authorization);
  if (id(sub)) return { value: String(sub), source: "token" };
  return sessionOf(h.cookie);
}

// A signed-in session the request carries as a cookie: a session token that is a JWT names its user
// (Clerk's __session, Supabase's); an opaque one (Auth.js, express-session) stands for the person as
// itself, and like every id leaves the app only as a digest.
const SESSIONS = /(?:^|;\s*)(__session|__Secure-authjs\.session-token|authjs\.session-token|__Secure-next-auth\.session-token|next-auth\.session-token|sb-access-token|connect\.sid|sessionid|session|sid)=([^;]{8,4096})/;
function sessionOf(cookie) {
  const m = typeof cookie === "string" ? SESSIONS.exec(cookie) : null;
  if (!m) return null;
  let value = m[2];
  try { value = decodeURIComponent(value); } catch {}
  const sub = tokenSubject(`Bearer ${value}`);
  return id(sub) ? { value: String(sub), source: "token" } : { value: `${m[1]}:${value}`, source: "session" };
}

// Who opened a socket: what a Socket.IO client sent when it connected (its auth), else the upgrade
// request (its cookies and headers, or a token in its query, where browsers put one).
const TOKEN_KEYS = ["token", "accessToken", "access_token", "jwt", "authorization"];
export function socketPersonOf(req, auth) {
  if (auth && typeof auth === "object") {
    const user = firstId(auth.userId, auth.user_id);
    if (id(user)) return { value: String(user), source: "body" };
    const sub = TOKEN_KEYS.map((k) => auth[k]).filter((v) => typeof v === "string").map(bearer).find(id);
    if (sub !== undefined) return { value: String(sub), source: "token" };
  }
  if (!req) return null;
  const found = personOf(req);
  if (found) return found;
  const query = new URLSearchParams(String(req.url ?? "").split("?")[1] ?? "");
  const sub = TOKEN_KEYS.map((k) => query.get(k)).filter(Boolean).map(bearer).find(id);
  return sub === undefined ? null : { value: String(sub), source: "token" };
}
const bearer = (v) => tokenSubject(/^Bearer\s/i.test(v) ? v : `Bearer ${v}`);

// The ids in a JSON body the app's framework read: a conversation field, the Vercel AI SDK's chat id
// beside its messages, and a person field.
export function fromBody(parts) {
  if (!parts?.length) return {};
  let body;
  try {
    body = JSON.parse(textOf(parts));
  } catch {
    return {};
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const conversation = CONVERSATION.map((k) => body[k]).find(id) ?? (id(body.id) && Array.isArray(body.messages) ? body.id : undefined);
  const user = firstId(body.userId, body.user_id, typeof body.user === "string" ? body.user : undefined);
  return { conversation: conversation === undefined ? undefined : String(conversation), user: user === undefined ? undefined : String(user) };
}

export function conversationOf(req) {
  for (const from of [req.body, req.params, req.query]) {
    if (!from || typeof from !== "object") continue;
    for (const k of CONVERSATION) if (id(from[k])) return { value: String(from[k]), source: "request" };
  }
  const m = IN_PATH.exec((req.originalUrl ?? req.url ?? "").split("?")[0]);
  return m ? { value: m[1], source: "request" } : null;
}

// The subject of a bearer JSON Web Token, read without verifying it: it names a person for grouping
// only, so it is sent marked as the token's word.
function tokenSubject(header) {
  if (typeof header !== "string" || header.length > 8192 || !/^Bearer\s/i.test(header)) return undefined;
  const parts = header.slice(7).trim().split(".");
  if (parts.length !== 3) return undefined;
  try {
    const claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    return firstId(claims.sub, claims.user_id, claims.uid, claims.id);
  } catch {
    return undefined;
  }
}

// The text a person received, from the bytes the app sent: a stream's text events joined (a closing
// event that repeats the whole answer replaces the pieces), a JSON answer's text field, or plain text.
export function deliveredText(type = "", raw = "") {
  if (!raw) return "";
  let text = "";
  if (type.includes("event-stream") || /^data:/m.test(raw.slice(0, 200))) {
    for (const block of raw.split(/\r?\n\r?\n/)) {
      let data = "";
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("data:")) data += line.slice(line[5] === " " ? 6 : 5);
        else if (/^0:"/.test(line)) data += line.slice(2);
      }
      if (!data || data === "[DONE]") continue;
      const event = parse(data);
      if (event && typeof event === "object" && typeof event.type === "string" && NOT_TEXT.test(event.type) && !/delta|chunk|text|done|message|end/i.test(event.type)) continue;
      const t = typeof event === "string" ? event : textIn(event);
      if (!t) continue;
      text = text && t.length >= text.length && t.startsWith(text.slice(0, 40)) ? t : text + t;
    }
  } else if (type.includes("json")) {
    text = textIn(parse(raw));
  } else if (type.startsWith("text/")) {
    text = raw;
  }
  return text.length > MOST_TEXT ? text.slice(0, MOST_TEXT) : text;
}

function textIn(v, depth = 0) {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object" || depth > 4) return "";
  if (Array.isArray(v)) return v.map((x) => textIn(x, depth + 1)).join("");
  if (v.choices) return textIn(v.choices[0]?.delta ?? v.choices[0]?.message, depth + 1);
  for (const k of TEXT_KEYS) {
    if (!(k in v)) continue;
    const t = textIn(v[k], depth + 1);
    if (t) return t;
  }
  return "";
}

function parse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

// Plain text of a message or output in any provider's shape: strings, content parts, blocks, parts.
export function plain(v, depth = 0) {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object" || depth > 5) return "";
  if (Array.isArray(v)) return v.map((x) => plain(x, depth + 1)).filter(Boolean).join("\n");
  if (typeof v.text === "string") return v.text;
  return plain(v.content ?? v.parts ?? v.output, depth + 1);
}

// The same words however the app re-sent them: case, markup and spacing set aside, the opening kept.
export function gist(text) {
  const g = String(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 200);
  return g.length >= 8 ? g : null;
}
