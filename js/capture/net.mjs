import { adopt, alone, current } from "../scope.mjs";
import { now, on } from "../state.mjs";
import { room } from "./budget.mjs";
import { apiOf, hostOf, pathOf, providerOf } from "./match.mjs";

// Every outbound request, whatever client made it. A model call keeps its request and response bytes
// (by reference where nothing can change them, copied where a pooled buffer could) for the flush to
// read; any other request made while a turn is open keeps only its method, host, path and timing.
// Nothing here changes a request, a response or when the app sees either.

const builtin = (name) => globalThis.process?.getBuiltinModule?.(name);
const PATCHED = Symbol.for("cortad.patched");
const SUBSCRIBED = Symbol.for("cortad.undici");
const UNDICI = Symbol.for("cortad.undici.socket");
const MOST_LIFE_MS = 10 * 60_000;

export function installNet() {
  const http = builtin("node:http");
  const dc = builtin("node:diagnostics_channel");
  if (http && dc) clientRequests(http, dc);
  // fetch's own HTTP/2 connections: read as fetch (through undici's channels or the fetch wrapper),
  // so their streams are not read a second time below.
  if (dc && !globalThis[SUBSCRIBED]) dc.subscribe("undici:client:connected", ({ socket }) => { try { socket[UNDICI] = true; } catch {} });
  const http2 = builtin("node:http2");
  if (http2) try { h2(http2); } catch {}
  if (dc && undiciBodies()) undiciChannels(dc);
  else wrapFetch();
  if (dc) globalThis[SUBSCRIBED] = true;
}

// begin and keep are what every outbound request and chunk pays; test/bench-capture.mjs times them.
export function begin(method, origin, target) {
  const turn = current();
  if (!turn && method !== "POST" && method !== "post") return null;
  const path = pathOf(target);
  const api = apiOf(method, path, origin);
  if (!api) return turn && !own(origin, path) ? step(turn, method, origin, path) : null;
  if (!on()) return null;
  const host = hostOf(origin);
  const call = { provider: providerOf(host, api), host, api, path, start: now(), http: { sent: [], got: [], bytes: 0, status: 0 } };
  if (turn) adopt(turn, call);
  else call.loose = true;
  return call;
}

// Bounded as Cortad keeps them: a host to 255 characters, a path to 1,024.
function step(turn, method, origin, path) {
  const span = { kind: "http", method, host: hostOf(origin).slice(0, 255), path: path.slice(0, 1_024), start: now(), status: 0 };
  turn.span?.(span);
  return span;
}

function finish(rec, error) {
  if (!rec || rec.end !== undefined) return;
  rec.end = now();
  if (error) rec.error = error;
  if (rec.loose) alone(rec);
  else rec.turn?.settle?.();
}

export function keep(call, list, chunk, copy) {
  if (!call.http || !room(call, typeof chunk === "string" ? chunk.length : chunk.byteLength)) return;
  list.push(copy && typeof chunk !== "string" && (chunk.byteOffset !== 0 || chunk.byteLength !== chunk.buffer.byteLength) ? Uint8Array.prototype.slice.call(chunk) : chunk);
}

// node:http and node:https: axios, got, node-fetch and older SDKs. The request's own write and end
// see the body as it is sent, in the caller's async context; the runtime's channels report the
// response and any error, so no listener is ever added to the app's request: one would stop Node
// discarding a response nobody reads, or swallow an error the app should see.
function clientRequests(http, dc) {
  const proto = http.ClientRequest?.prototype;
  if (!proto || Object.hasOwn(proto, PATCHED)) return;
  proto[PATCHED] = true;
  const recs = new WeakMap();
  const recOf = (req) => {
    let rec = recs.get(req);
    if (rec === undefined) {
      rec = begin(req.method, `${req.protocol}//${req.host}`, req.path);
      recs.set(req, rec);
    }
    return rec;
  };
  dc.subscribe("http.client.response.finish", ({ request, response: res }) => {
    const rec = recs.get(request);
    if (rec) try { response(rec, res); } catch {}
  });
  dc.subscribe("http.client.request.error", ({ request, error }) => finish(recs.get(request), error));
  watchWrites(proto, recOf);
}

// A request's own write and end, which see its body as it is sent.
function watchWrites(target, recOf) {
  const write = target.write;
  const end = target.end;
  target.write = function (chunk, encoding) {
    try { sent(recOf(this), chunk, encoding); } catch {}
    return write.apply(this, arguments);
  };
  target.end = function (chunk, encoding) {
    try { sent(recOf(this), chunk, encoding); } catch {}
    return end.apply(this, arguments);
  };
}

function sent(rec, chunk, encoding) {
  if (!rec?.http || chunk == null || typeof chunk === "function") return;
  const text = typeof chunk === "string" && typeof encoding === "string" && encoding !== "utf8" && encoding !== "utf-8";
  keep(rec, rec.http.sent, text ? Buffer.from(chunk, encoding) : chunk, true);
}

// node:http2 clients (grpc-js, got in http2 mode, hand-written clients): every session shares one
// prototype, reached through a session that never connects, so streams are seen however the app
// imported connect.
function h2(http2) {
  const { Duplex } = builtin("node:stream");
  const probe = http2.connect("http://localhost", { createConnection: () => new Duplex({ read() {}, write(_c, _e, done) { done(); } }) });
  probe.on("error", () => {});
  const proto = Object.getPrototypeOf(probe);
  probe.destroy();
  if (typeof proto?.request !== "function" || Object.hasOwn(proto, PATCHED)) return;
  proto[PATCHED] = true;
  const request = proto.request;
  proto.request = function () {
    const stream = request.apply(this, arguments);
    try { h2stream(stream); } catch {}
    return stream;
  };
}

function h2stream(stream) {
  if (stream.session?.socket?.[UNDICI]) return;
  const headers = stream.sentHeaders;
  const rec = begin(headers[":method"], `${headers[":scheme"]}://${headers[":authority"]}`, headers[":path"]);
  if (!rec) return;
  if (rec.http) watchWrites(stream, () => rec);
  const emit = stream.emit;
  stream.emit = function (event, a) {
    try {
      if (event === "response") {
        rec.status = a[":status"];
        if (rec.http) Object.assign(rec.http, { status: a[":status"], type: a["content-type"], encoding: a["content-encoding"], grpc: grpcStatus(a) });
      } else if (event === "trailers") {
        if (rec.http) rec.http.grpc = grpcStatus(a) ?? rec.http.grpc;
      } else if (event === "data") {
        if (rec.http) { rec.first ??= now(); keep(rec, rec.http.got, a, false); }
      } else if (event === "end") finish(rec);
      else if (event === "error") finish(rec, a);
      else if (event === "close") finish(rec, stream.rstCode ? abort() : undefined);
    } catch {}
    return emit.apply(this, arguments);
  };
}

// gRPC's own status: in the trailers, or in the headers of an answer that is only trailers.
function grpcStatus(headers) {
  const code = headers?.["grpc-status"];
  if (code === undefined) return undefined;
  let message = String(headers["grpc-message"] ?? "");
  try { message = decodeURIComponent(message); } catch {}
  return { code: String(code), message };
}

function response(rec, res) {
  rec.status = res.statusCode;
  if (!rec.http) { res.once("end", () => finish(rec)).once("close", () => finish(rec)); return; }
  Object.assign(rec.http, { status: res.statusCode, type: res.headers["content-type"], encoding: res.headers["content-encoding"] });
  const emit = res.emit;
  res.emit = function (event, chunk) {
    try {
      if (event === "data") { rec.first ??= now(); keep(rec, rec.http.got, chunk, false); }
      else if (event === "end") finish(rec);
      else if (event === "error" || event === "aborted") finish(rec, event === "error" ? chunk : abort());
      else if (event === "close") finish(rec, res.complete || rec.status >= 400 ? undefined : abort());
    } catch {}
    return emit.apply(this, arguments);
  };
}

// fetch, where the runtime reports request and response bodies itself (undici 7.11 and later: Node
// 24 and newer): every fetch is seen, whenever the client that made it was created.
function undiciChannels(dc) {
  if (globalThis[SUBSCRIBED]) return;
  const recs = new WeakMap();
  dc.subscribe("undici:request:create", ({ request }) => {
    try { const rec = begin(request.method, String(request.origin), request.path); if (rec) recs.set(request, rec); } catch {}
  });
  dc.subscribe("undici:request:bodyChunkSent", ({ request, chunk }) => {
    const rec = recs.get(request);
    if (rec?.http) keep(rec, rec.http.sent, chunk, true);
  });
  dc.subscribe("undici:request:headers", ({ request, response }) => {
    const rec = recs.get(request);
    if (!rec) return;
    rec.status = response.statusCode;
    if (rec.http) Object.assign(rec.http, { status: response.statusCode, ...headersOf(response.headers) });
  });
  dc.subscribe("undici:request:bodyChunkReceived", ({ request, chunk }) => {
    const rec = recs.get(request);
    if (!rec?.http) return;
    rec.first ??= now();
    keep(rec, rec.http.got, chunk, false);
  });
  dc.subscribe("undici:request:trailers", ({ request }) => finish(recs.get(request)));
  dc.subscribe("undici:request:error", ({ request, error }) => finish(recs.get(request), error));
}

// fetch everywhere else (Node 22, Bun, Deno, edge runtimes): the global is wrapped, and a model call's
// response is read from a clone the app never sees, so its own stream stays exactly as it was.
// ponytail: an app that stops reading without aborting leaves the clone reading to the end; a call is
// given up after ten minutes.
function wrapFetch() {
  const original = globalThis.fetch;
  if (typeof original !== "function" || original[PATCHED]) return;
  const wrapped = function fetch(input, init) {
    let rec = null;
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
      if (url) rec = begin((init?.method ?? input?.method ?? "GET").toUpperCase(), url, url);
      if (rec?.http) requestBody(rec, input, init);
    } catch {}
    const out = original.apply(this, arguments);
    if (rec) out.then((res) => { try { responseBody(rec, res); } catch { finish(rec); } }, (e) => finish(rec, e));
    return out;
  };
  wrapped[PATCHED] = true;
  globalThis.fetch = wrapped;
}

function requestBody(rec, input, init) {
  const body = init?.body;
  if (typeof body === "string") keep(rec, rec.http.sent, body, false);
  else if (body instanceof URLSearchParams) keep(rec, rec.http.sent, String(body), false);
  else if (ArrayBuffer.isView(body)) keep(rec, rec.http.sent, body, true);
  else if (body instanceof ArrayBuffer) keep(rec, rec.http.sent, new Uint8Array(body.slice(0)), false);
  else if (body == null && typeof input?.clone === "function" && input.body) input.clone().text().then((t) => keep(rec, rec.http.sent, t, false), () => {});
}

function responseBody(rec, res) {
  rec.status = res.status;
  if (!rec.http) return finish(rec);
  // A fetch Response is already decompressed. Bytes are kept as they come: a stream can be binary.
  Object.assign(rec.http, { status: res.status, type: res.headers.get("content-type") ?? undefined, encoding: undefined });
  if (!res.body) return finish(rec);
  const reader = res.clone().body.getReader();
  const timer = setTimeout(() => reader.cancel().catch(() => {}), MOST_LIFE_MS);
  timer.unref?.();
  const pump = () => reader.read().then(({ done, value }) => {
    if (done) { clearTimeout(timer); return finish(rec); }
    rec.first ??= now();
    keep(rec, rec.http.got, value, false);
    if (rec.http?.cut) { clearTimeout(timer); reader.cancel().catch(() => {}); return finish(rec); }
    return pump();
  }, (e) => { clearTimeout(timer); finish(rec, e); });
  pump();
}

function undiciBodies() {
  const [major, minor] = (globalThis.process?.versions?.undici ?? "0.0").split(".").map(Number);
  return major > 7 || (major === 7 && minor >= 11);
}

function headersOf(raw) {
  const out = {};
  for (let i = 0; i + 1 < raw?.length; i += 2) {
    const k = String(raw[i]).toLowerCase();
    if (k === "content-type") out.type = String(raw[i + 1]);
    else if (k === "content-encoding") out.encoding = String(raw[i + 1]);
  }
  return out;
}

// Deming's own sends (its API, under /api/v1/) are never a step of the app's turn.
function own(origin, path) {
  const endpoint = on()?.endpoint;
  return endpoint !== undefined && path.startsWith("/api/v1/") && hostOf(origin) === hostOf(endpoint);
}

const abort = () => Object.assign(new Error("The response was cut off before it finished."), { name: "AbortError" });
