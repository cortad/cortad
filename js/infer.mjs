import { textOf } from "./capture/read.mjs";
import { on } from "./state.mjs";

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
const VISIT = /^[0-9a-f-]{8,64}$/;
const VISIT_LANGUAGE = /(?:^|,)[ \t]*x-cortad-([0-9a-f]{8})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{8})[ \t]*(?:,|$)/;
const SAME_SITE = new Set(["same-origin", "same-site"]);

// The person the app's own server-side auth already verified and left on the request (Passport's
// req.user, express-jwt's req.auth, a server-side session's user), else the header the app's own
// gateway sets, where CORTAD_USER_HEADER names it. Nothing else a client sends names anyone.
export function personOf(req) {
  const u = req.user ?? req.auth ?? req.session?.user;
  const fromUser = u && typeof u === "object" ? firstId(u.id, u._id?.toString?.(), u.userId, u.user_id, u.sub, u.uid) : u;
  if (id(fromUser)) return { value: String(fromUser), source: "request" };
  const header = on()?.userHeader;
  const given = header ? once(req, header) : undefined;
  return id(given) ? { value: given, source: "header" } : null;
}

// A header's value where it arrived once. Node joins a repeated header in req.headers, and a gateway
// that appends leaves the client's copy in the join, so one sent more than once names no one. A request
// that keeps no copies apart (a fetch Request, a Lambda event) is read as it is.
function once(req, name) {
  const each = req.headersDistinct?.[name];
  if (!each) return req.headers?.[name];
  return each.length === 1 ? each[0] : undefined;
}

// Who opened a socket: the user the server's own middleware verified and left on it (Socket.IO's
// socket.data.user), else what the upgrade request shows, as for any request.
export function socketPersonOf(req, verified) {
  return (verified != null && personOf({ user: verified })) || (req ? personOf(req) : null);
}

// The conversation in a JSON body the app's framework read: a conversation field, or the Vercel AI
// SDK's chat id beside its messages.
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
  return { conversation: conversation === undefined ? undefined : String(conversation) };
}

// The Cortad page tag's visit, which links the turn to its recording: its header on a request to the
// page's own server; on the app's other hosts a Content-Language entry x-cortad- and its 32 hex digits
// in four groups of 8, a valid BCP 47 tag CORS lets through unasked; or its cookie (up to the first
// dot) where the app sends credentials. Any site's page can send that Content-Language unasked too, so
// it counts only on a request the browser marks as from the app's own site, which page script cannot fake.
export function visitOf(req) {
  const header = req.headers?.["x-cortad-visit"];
  if (typeof header === "string" && VISIT.test(header)) return header;
  const language = SAME_SITE.has(req.headers?.["sec-fetch-site"]) && VISIT_LANGUAGE.exec(req.headers["content-language"] ?? "");
  if (language) return `${language[1]}-${language[2]}-${language[3]}-${language[4]}-${language[5]}${language[6]}`;
  const cookie = /(?:^|;\s*)cortad_visit=([^;.]+)/.exec(req.headers?.cookie ?? "")?.[1];
  return cookie && VISIT.test(cookie) ? cookie : undefined;
}

export function conversationOf(req) {
  for (const from of [req.body, req.params, req.query]) {
    if (!from || typeof from !== "object") continue;
    for (const k of CONVERSATION) if (id(from[k])) return { value: String(from[k]), source: "request" };
  }
  const m = IN_PATH.exec((req.originalUrl ?? req.url ?? "").split("?")[0]);
  return m ? { value: m[1], source: "request" } : null;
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
