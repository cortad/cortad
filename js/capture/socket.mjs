import { current, keepAlive } from "../scope.mjs";
import { now, on } from "../state.mjs";
import * as inbound from "./inbound.mjs";
import { hostOf } from "./match.mjs";

// Realtime model APIs over WebSocket: OpenAI's and Azure's Realtime and Gemini Live, through the `ws`
// package (every copy of it, however it was imported) and the global WebSocket. A socket is one
// conversation; each answer the model finishes on it is one turn. Events are kept as they pass, audio
// left out, and read on the flush. Nothing is sent, held back or changed on the socket. Sockets the
// app serves itself are inbound.mjs's.

const builtin = (name) => globalThis.process?.getBuiltinModule?.(name);
const PATCHED = Symbol.for("cortad.patched");
const SESSION = Symbol("cortad.realtime");
const REALTIME = /\/realtime\b|BidiGenerateContent/;
const MOST_EVENTS = 2_000;
// Audio streamed in and out is bytes, never words: those events are not kept.
const AUDIO = /"type"\s*:\s*"(?:input_audio_buffer\.append|response\.(?:output_)?audio\.delta)"|"realtime_?[Ii]nput"|"inline_?[Dd]ata"/;
const DONE = { openai: /"type"\s*:\s*"response\.done"/, gemini: /"turnComplete"\s*:\s*true/ };

export function installSockets() {
  const G = globalThis.WebSocket;
  if (typeof G === "function" && G.prototype && !Object.hasOwn(G.prototype, PATCHED)) global(G.prototype);
  const Module = builtin("node:module");
  if (!Module || Module._load[PATCHED]) return;
  // Copies of ws already loaded, then every copy loaded after, however the app imports it.
  for (const loaded of Object.values(Module._cache ?? {})) seen(loaded?.exports);
  const load = Module._load;
  Module._load = function () {
    const out = load.apply(this, arguments);
    try { seen(out); } catch {}
    return out;
  };
  Module._load[PATCHED] = true;
}

const isWs = (x) => typeof x === "function" && typeof x.prototype?.send === "function" && x.CONNECTING === 0 && typeof x.prototype?.emit === "function";

// The ws package's socket and its server, and Socket.IO's server socket, whichever a module exports.
function seen(exports) {
  if (isWs(exports)) { ws(exports.prototype); inbound.servers(exports.WebSocketServer ?? exports.Server); }
  else if (typeof exports?.prototype?.handleUpgrade === "function" && typeof exports.prototype.shouldHandle === "function") inbound.servers(exports);
  else if (typeof exports?.Socket?.prototype?.onevent === "function") inbound.socketIo(exports.Socket);
}

// A realtime socket's session. Opened inside a turn the app named (deming.run, deming.context or
// deming.begin), its answers carry that turn's person and conversation.
function sessionFor(url) {
  const at = String(url ?? "");
  if (!REALTIME.test(at)) return null;
  const kind = at.includes("BidiGenerateContent") ? "gemini" : "openai";
  const named = current();
  const user = named?.said?.user ?? named?.user;
  const conversation = named?.said?.conversation ?? named?.conversation;
  return { id: crypto.randomUUID(), kind, url: at.split("?")[0], model: /[?&]model=([^&]+)/.exec(at)?.[1], events: [], start: now(), user, conversation };
}

function sent(session, data) {
  if (!session || typeof data !== "string" || AUDIO.test(data)) return;
  session.events.push({ out: true, data });
  if (session.events.length > MOST_EVENTS) session.events.shift();
}

const USAGE = /"usageMetadata"/;
const WAIT_MS = 2_000;

function received(session, data) {
  if (!session) return;
  const text = typeof data === "string" ? data : data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? new TextDecoder().decode(data) : null;
  if (text === null || AUDIO.test(text)) return;
  // Gemini counts an answer's tokens in the message after its turnComplete: that one is the answer's,
  // and any other message starts the next.
  if (session.waiting && !USAGE.test(text)) answered(session);
  session.events.push({ out: false, data: text });
  if (session.events.length > MOST_EVENTS) session.events.shift();
  if (session.waiting) return answered(session);
  if (!DONE[session.kind].test(text)) return;
  if (session.kind !== "gemini") return answered(session);
  session.waiting = setTimeout(() => answered(session), WAIT_MS);
  session.waiting.unref?.();
}

// One finished answer: a turn of the socket's conversation, holding every event so far.
function answered(session) {
  if (session.waiting) { clearTimeout(session.waiting); session.waiting = null; }
  const wire = on();
  if (!wire) return;
  const end = now();
  const call = { provider: session.kind === "gemini" ? "google" : "openai", host: hostOf(session.url), api: `realtime.${session.kind}`, path: session.url, model: session.model, events: session.events.slice(), start: session.last ?? session.start, end };
  session.last = end;
  wire.push("turns", {
    id: crypto.randomUUID(), auto: true, start: call.start, finish: end, calls: [call],
    conversation: session.conversation ?? `realtime:${session.id}`, conversation_source: session.conversation ? "app" : "request",
    user: session.user, user_source: session.user ? "app" : undefined,
  });
  keepAlive(() => wire.flush());
}


// The ws package: its own send, and its emit for each message, which every listener style goes through.
function ws(proto) {
  if (Object.hasOwn(proto, PATCHED)) return;
  proto[PATCHED] = true;
  const send = proto.send;
  const emit = proto.emit;
  proto.send = function (data) {
    try {
      if (this._isServer) inbound.sent(this, data);
      else { this[SESSION] ??= sessionFor(this.url) ?? false; if (this[SESSION]) sent(this[SESSION], typeof data === "string" ? data : null); }
    } catch {}
    return send.apply(this, arguments);
  };
  proto.emit = function (event, data, binary) {
    if (event === "message" && !binary && this._isServer) {
      const args = arguments;
      return inbound.received(this, data, () => emit.apply(this, args));
    }
    try { if (event === "message" && !binary) { this[SESSION] ??= sessionFor(this.url) ?? false; if (this[SESSION]) received(this[SESSION], data); } } catch {}
    return emit.apply(this, arguments);
  };
}

// The global WebSocket: its send, and its dispatchEvent for each message.
function global(proto) {
  proto[PATCHED] = true;
  const send = proto.send;
  const dispatch = proto.dispatchEvent;
  proto.send = function (data) {
    try { this[SESSION] ??= sessionFor(this.url) ?? false; if (this[SESSION]) sent(this[SESSION], typeof data === "string" ? data : null); } catch {}
    return send.apply(this, arguments);
  };
  proto.dispatchEvent = function (event) {
    try { if (event?.type === "message") { this[SESSION] ??= sessionFor(this.url) ?? false; if (this[SESSION]) received(this[SESSION], event.data); } } catch {}
    return dispatch.apply(this, arguments);
  };
}
