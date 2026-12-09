import { conversationOf, personOf } from "../infer.mjs";
import { within } from "../scope.mjs";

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
  const wrapped = function (request, ...rest) {
    if (!(request instanceof Request)) return handler.call(this, request, ...rest);
    const req = nodeLike(request);
    const body = bodyOf(request);
    return within(undefined, () => handler.call(this, request, ...rest), (res) => {
      const delivered = res instanceof Response ? deliveredOf(res) : undefined;
      return { status: res?.status, user: personOf(req), conversation: conversationOf(req), body, delivered };
    });
  };
  wrapped[PATCHED] = true;
  return wrapped;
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
  pump();
  return { type, parts };
}
