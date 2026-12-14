import { conversationOf, personOf, visitOf } from "../infer.mjs";
import { Scope } from "../scope.mjs";
import { context } from "../state.mjs";

// Bun's and Deno's own servers: a turn around each request, as Node's servers have. The ids come
// from the request's URL and headers, and from a JSON body read from a clone, so the app's own
// stream is never touched; what the person receives is read from a clone of the response.

const PATCHED = Symbol.for("cortad.patched");
const MOST_BODY = 256 * 1024;
const MOST_DELIVERED = 128 * 1024;
const SENT = /^(?:text\/|application\/(?:[\w.+-]*json|x-ndjson))/;

export function installRuntimes() {
  const bun = globalThis.Bun;
  if (bun?.serve && !bun.serve[PATCHED]) {
    const serve = bun.serve;
    const wrapped = function (options, ...rest) {
      return serve.call(this, options && typeof options === "object" ? bunOptions(options) : options, ...rest);
    };
    wrapped[PATCHED] = true;
    try { bun.serve = wrapped; } catch {}
  }
  const deno = globalThis.Deno;
  if (deno?.serve && !deno.serve[PATCHED]) {
    const serve = deno.serve;
    const wrapped = function (a, b) {
      if (typeof a === "function") return serve.call(this, scoped(a));
      if (typeof b === "function") return serve.call(this, a, scoped(b));
      if (typeof a?.handler === "function") return serve.call(this, { ...a, handler: scoped(a.handler) });
      return serve.apply(this, arguments);
    };
    wrapped[PATCHED] = true;
    try { deno.serve = wrapped; } catch {}
  }
}

// Bun.serve's fetch, and each function among its routes (alone or per method).
function bunOptions(options) {
  const out = { ...options };
  if (typeof options.fetch === "function") out.fetch = scoped(options.fetch);
  if (options.routes && typeof options.routes === "object") {
    out.routes = Object.fromEntries(Object.entries(options.routes).map(([path, route]) => [path,
      typeof route === "function" ? scoped(route)
        : route && typeof route === "object" && !(route instanceof Response) ? Object.fromEntries(Object.entries(route).map(([m, h]) => [m, typeof h === "function" ? scoped(h) : h]))
          : route]));
  }
  return out;
}

function scoped(handler) {
  if (handler[PATCHED]) return handler;
  // One declared parameter, as the handler's own: Deno builds a full Request only for a handler that
  // declares one.
  const wrapped = function (request, ...rest) {
    return request instanceof Request ? turnAround(handler, this, [request, ...rest]).out : handler.call(this, request, ...rest);
  };
  wrapped[PATCHED] = true;
  return wrapped;
}

// A fetch-style handler's call as a turn: who asked and in which conversation, read from the Request as
// from a Node request, and what the Response carried back, read whole before the turn goes. out: what
// the handler returned, untouched; ended: once the turn has gone, for a runtime that freezes after.
// deming.handler uses it for Workers and edge functions.
export function turnAround(handler, self, args) {
  const request = args[0];
  const req = request instanceof Request ? nodeLike(request) : null;
  const body = req && bodyOf(request);
  const scope = new Scope();
  let out;
  try {
    out = context.run(scope, () => handler.apply(self, args));
  } catch (e) {
    scope.close({ error: e });
    throw e;
  }
  // The response is cloned before the runtime takes it: at once when the handler answered at once, and
  // otherwise first among those waiting on it.
  const answered = (res) => {
    let delivered;
    try { delivered = res instanceof Response ? deliveredOf(res) : undefined; } catch {}
    const close = () => scope.close({ status: res?.status, user: req && personOf(req), conversation: req && conversationOf(req), visit: req && visitOf(req), body, delivered });
    if (delivered) delivered.read.then(close, close); else close();
  };
  if (typeof out?.then === "function") out.then((res) => { try { answered(res); } catch {} }, (e) => scope.close({ error: e }));
  else { try { answered(out); } catch {} }
  return { out, ended: scope.whenEnded() };
}

// What infer.mjs reads from a Node request, from a Web one.
function nodeLike(request) {
  const url = new URL(request.url);
  return { url: url.pathname + url.search, headers: Object.fromEntries(request.headers) };
}

// A JSON body up to its cap, read from a clone into the parts the flush reads.
function bodyOf(request) {
  const type = request.headers.get("content-type") ?? "";
  if (!/json/i.test(type) || !request.body || Number(request.headers.get("content-length") ?? 0) > MOST_BODY) return undefined;
  const parts = [];
  request.clone().text().then((t) => { if (t.length <= MOST_BODY) parts.push(t); }, () => {});
  return parts;
}

// What the Response carries, read from a clone; read: once it has all been read (or cut at the cap).
function deliveredOf(res) {
  const type = res.headers.get("content-type") ?? "";
  if (!SENT.test(type) || !res.body) return undefined;
  const parts = [];
  const reader = res.clone().body.getReader();
  let bytes = 0;
  const pump = () => reader.read().then(({ done, value }) => {
    if (done) return;
    bytes += value.byteLength;
    if (bytes > MOST_DELIVERED) return reader.cancel().catch(() => {});
    parts.push(value);
    return pump();
  }, () => {});
  return Object.defineProperty({ type, parts }, "read", { value: pump(), enumerable: false });
}
