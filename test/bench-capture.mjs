import { createServer, Server } from "node:http";
import { KEY } from "./fake.mjs";

// What the register line adds, measured where it runs: per incoming request (the turn opened around
// it), per outbound request outside and inside a turn, and per model call and streamed chunk. Exits 1
// when a figure is over its budget.

const BUDGET_NS = { request: 300, json: 500, lifecycle: 800, outside: 100, inside: 1_000, call: 10_000, chunk: 200 };
// The budgets hold on the machine they were set on, an Apple M4 Pro, where Node dispatches a bare
// request in 60 ns. A slower machine (a CI runner runs three to four times slower) gets them scaled by
// how much slower it dispatches the same request, measured below.
const REFERENCE_NS = 60;
const original = Server.prototype.emit;
process.env.CORTAD_API_KEY = KEY;
process.env.CORTAD_URL = "http://127.0.0.1:9";
await import("../js/register.mjs");
const { begin, keep } = await import("../js/capture/net.mjs");
const { Scope } = await import("../js/scope.mjs");
const { context } = await import("../js/state.mjs");

const median = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1];
function perOp(rounds, n, op) {
  const samples = [];
  for (let r = 0; r < rounds; r++) {
    const t = process.hrtime.bigint();
    for (let i = 0; i < n; i++) op(i);
    samples.push(Number(process.hrtime.bigint() - t) / n);
  }
  return median(samples);
}

// A request no model call is made for: the patched emit against the one it replaced.
// Fresh request and response objects each time, with EventEmitter's own emit, as a server makes them.
const server = createServer(() => {});
const { EventEmitter } = await import("node:events");
const fresh = (headers) => Object.assign(new EventEmitter(), { headers });
const res = () => Object.assign(new EventEmitter(), { once() {} });
const bare = () => original.call(server, "request", fresh({}), res());
const watched = () => server.emit("request", fresh({}), res());
perOp(3, 20_000, bare); perOp(3, 20_000, watched);
const request = median(Array.from({ length: 15 }, () => perOp(1, 50_000, watched) - perOp(1, 50_000, bare)));
const scale = Math.max(1, median(Array.from({ length: 15 }, () => perOp(1, 50_000, bare))) / REFERENCE_NS);
// A JSON request, whose body the turn watches as the framework reads it.
const jsonHeaders = { "content-type": "application/json", "content-length": "2048" };
const jsonBare = () => original.call(server, "request", fresh(jsonHeaders), res());
const jsonWatched = () => server.emit("request", fresh(jsonHeaders), res());
const json = median(Array.from({ length: 15 }, () => perOp(1, 50_000, jsonWatched) - perOp(1, 50_000, jsonBare)));
// A whole JSON request as a server lives it: the request, its body and end, the response's finish
// and close, each event run inside the turn.
const piece = Buffer.from('{"id":"c","messages":[]}');
const noop = () => {};
const lived = (start) => () => {
  const q = fresh(jsonHeaders);
  const r = res();
  q.on("data", noop); q.on("end", noop); r.on("finish", noop);
  start(q, r);
  q.emit("data", piece); q.emit("end"); r.emit("finish"); r.emit("close"); q.emit("close");
};
const lifecycle = median(Array.from({ length: 15 }, () => perOp(1, 50_000, lived((q, r) => server.emit("request", q, r))) - perOp(1, 50_000, lived((q, r) => original.call(server, "request", q, r)))));

// The request benchmarks above entered their turns in this script's own context; exit leaves it.
const outside = context.exit(() => perOp(15, 50_000, () => begin("GET", "https://api.example.com", "/v1/items?page=2")));
const inside = context.run(new Scope(), () => perOp(15, 20_000, () => begin("GET", "https://api.example.com", "/v1/items?page=2")));

const body = JSON.stringify({ model: "gpt-test", messages: [{ role: "user", content: "x".repeat(20_000) }] });
const call = context.run(new Scope(), () => perOp(15, 2_000, () => {
  const c = begin("POST", "https://api.openai.com", "/v1/chat/completions");
  keep(c, c.http.sent, body, false);
  c.http = null;
}));
const sse = Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: "word " } }] })}\n\n`);
const chunk = context.run(new Scope(), () => {
  const c = begin("POST", "https://api.openai.com", "/v1/chat/completions");
  return perOp(15, 2_000, () => keep(c, c.http.got, sse, false));
});

const figures = { request: Math.round(request), json: Math.round(json), lifecycle: Math.round(lifecycle), outside: Math.round(outside), inside: Math.round(inside), call: Math.round(call), chunk: Math.round(chunk) };
console.log(`a turn around a request: ${figures.request} ns; around a JSON request: ${figures.json} ns; a whole JSON request with its events: ${figures.lifecycle} ns`);
console.log(`an outbound request outside a turn: ${figures.outside} ns; inside one: ${figures.inside} ns`);
console.log(`a model call with a 20 KB prompt: ${figures.call} ns; each streamed chunk: ${figures.chunk} ns`);
const budget = (k) => Math.round(BUDGET_NS[k] * scale);
if (scale > 1.05) console.log(`this machine dispatches a request ${scale.toFixed(1)} times slower than the reference, so each budget is ${scale.toFixed(1)} times larger`);
const over = Object.keys(BUDGET_NS).filter((k) => figures[k] > budget(k));
if (over.length) {
  console.error(`over budget: ${over.map((k) => `${k} ${figures[k]} ns > ${budget(k)} ns`).join(", ")}`);
  process.exitCode = 1;
}
