import { conversationOf, personOf } from "../infer.mjs";
import { Scope } from "../scope.mjs";
import { context } from "../state.mjs";

// A turn around every request the app's server receives. Opening one costs a small object and an
// async context; a request that never calls a model sends nothing and leaves nothing behind. Once a
// model call joins, the response is watched: what the person receives, its status, and when it closes.

const builtin = (name) => globalThis.process?.getBuiltinModule?.(name);
const PATCHED = Symbol.for("cortad.patched");
const SCOPE = Symbol("cortad.scope");
const EMIT = builtin("node:events")?.EventEmitter.prototype.emit;
const MOST_BODY = 256 * 1024;
const MONITORED = Symbol.for("cortad.monitored");
const MOST_DELIVERED = 128 * 1024;
const SENT = /^(?:text\/|application\/(?:[\w.+-]*json|x-ndjson))/;
const VISIT = /^[0-9a-f-]{8,64}$/;

export function installServer() {
  if (!context) return;
  for (const name of ["node:http", "node:https"]) serve(builtin(name)?.Server?.prototype);
  // An error nobody caught marks the turn it happened in; the process goes on exactly as before.
  if (globalThis[MONITORED]) return;
  globalThis[MONITORED] = true;
  globalThis.process?.on?.("uncaughtExceptionMonitor", (error) => {
    const store = context.getStore();
    if (store instanceof Scope) store.error ??= error;
  });
}

function serve(proto) {
  if (!proto || Object.hasOwn(proto, PATCHED)) return;
  proto[PATCHED] = true;
  const emit = proto.emit;
  proto.emit = function (event, req, res) {
    if (event !== "request" || res === undefined) return emit.apply(this, arguments);
    const scope = new Scope();
    scope.first = () => watch(scope, req, res);
    bind(scope, req, res);
    // Entered for the rest of this callback and everything it starts. Each request enters its own
    // before its handler runs, so pipelined and keep-alive requests never see another's turn.
    context.enterWith(scope);
    return emit.apply(this, arguments);
  };
}

// The request's and response's events run inside the turn, as their listeners were added there: a
// server that answers from req.on("end") is still answering this request. And a JSON request's body is
// seen as the app's framework reads it (its emit, never a read of our own), so the ids in it are known
// whatever framework parsed it; kept by reference, read on the flush, only for a turn with a model call.
// One shared function per kind does it, with the turn kept on the object, so a request allocates nothing.
function bind(scope, req, res) {
  const type = req.headers?.["content-type"];
  scope.room = typeof type === "string" && /json/i.test(type) && Number(req.headers["content-length"] ?? 0) <= MOST_BODY ? MOST_BODY : -1;
  // Only where the emit is still EventEmitter's own: one a framework replaced is left as it is.
  if (req.emit === EMIT) { req[SCOPE] = scope; req.emit = requestEmit; }
  if (res.emit === EMIT) { res[SCOPE] = scope; res.emit = responseEmit; }
}

// The events after which an app goes on to answer: the body complete, the response sent or closed.
// Body chunks never need the turn; entering it costs most on Node 24 and later, so only these do.
const ANSWERING = new Set(["end", "finish", "close"]);

function requestEmit(event, chunk) {
  const scope = this[SCOPE];
  if (scope.room >= 0 && event === "data" && chunk != null) {
    try { scope.room -= chunk.length; if (scope.room >= 0) (scope.body ??= []).push(chunk); } catch {}
  }
  return within(this, scope, event, arguments);
}

function responseEmit(event) {
  return within(this, this[SCOPE], event, arguments);
}

function within(emitter, scope, event, args) {
  if (ANSWERING.has(event) && context.getStore() !== scope && emitter.listenerCount(event) > 0) context.enterWith(scope);
  return EMIT.apply(emitter, args);
}

// The Cortad page tag's visit, which links the turn to its recording: its header on a request to the
// page's own server, or its cookie (up to the first dot) on another host of the same site.
function visitOf(req) {
  const header = req.headers?.["x-cortad-visit"];
  if (typeof header === "string" && VISIT.test(header)) return header;
  const cookie = /(?:^|;\s*)cortad_visit=([^;.]+)/.exec(req.headers?.cookie ?? "")?.[1];
  return cookie && VISIT.test(cookie) ? cookie : undefined;
}

function watch(scope, req, res) {
  const close = () => {
    try {
      scope.close({
        status: res.statusCode, aborted: !res.writableFinished, error: scope.error ?? (res.statusCode >= 500 ? { status: res.statusCode } : undefined),
        delivered: scope.sent ? { type: scope.sentType, parts: scope.sent } : undefined,
        user: personOf(req), conversation: conversationOf(req), visit: visitOf(req), body: scope.body,
      });
    } catch {}
  };
  // A response already sent before the first model call: the turn closes now and waits for its calls.
  if (res.writableFinished || res.destroyed) close();
  else res.once("close", close);
  const write = res.write;
  const end = res.end;
  res.write = function (chunk, encoding) {
    try { sent(scope, res, chunk, encoding); } catch {}
    return write.apply(this, arguments);
  };
  res.end = function (chunk, encoding) {
    try { if (typeof chunk !== "function") sent(scope, res, chunk, encoding); } catch {}
    return end.apply(this, arguments);
  };
}

// What the person receives, as the app writes it, inside any compression the app adds on the way out.
function sent(scope, res, chunk, encoding) {
  if (chunk == null || scope.sentCut) return;
  if (scope.sentType === undefined) scope.sentType = typeOf(res);
  if (!SENT.test(scope.sentType)) { scope.sentCut = true; return; }
  const bytes = typeof chunk === "string" ? chunk.length : chunk.byteLength;
  if (typeof chunk !== "string" && chunk[0] === 0x1f && chunk[1] === 0x8b) { scope.sentCut = true; return; }
  if ((scope.sentBytes ?? 0) + bytes > MOST_DELIVERED) { scope.sentCut = true; return; }
  scope.sentBytes = (scope.sentBytes ?? 0) + bytes;
  // Kept as written; the flush joins and decodes them.
  (scope.sent ??= []).push(typeof chunk === "string" && encoding && encoding !== "utf8" && encoding !== "utf-8" ? Buffer.from(chunk, encoding) : chunk);
}

// The content type the response declares: set with setHeader, or given to writeHead, which Node
// writes out without keeping where getHeader looks.
function typeOf(res) {
  const set = res.getHeader("content-type");
  if (set !== undefined) return String(set);
  return /^content-type:[ \t]*([^\r\n]*)/im.exec(res._header ?? "")?.[1] ?? "";
}
