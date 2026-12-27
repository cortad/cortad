import OpenAI from "openai";
import { EventEmitter } from "node:events";
import { createServer, Server } from "node:http";
import { Wire } from "../js/wire.mjs";
import { KEY, fake } from "./fake.mjs";

// What Deming adds to a request, measured: begin and end alone, and a model call through the real
// OpenAI SDK with and without wrap (the network replaced by a canned answer, so only code is timed).
// Exits 1 when a figure is over its budget. Budgets sit well above the measured figures in the
// README, so only a real regression trips them.

const BUDGET_NS = { turn: 2_000, call: 10_000, identify: 500 };
const BUDGET_STALL_MS = { plain: 150, health: 400 };
// The budgets hold on the machine they were set on, where Node dispatches a bare request in 60 ns, the
// reference test/bench-capture.mjs uses. A slower machine, such as a CI runner, gets them scaled by how
// much slower it dispatches the same request.
const REFERENCE_NS = 60;
const original = Server.prototype.emit;
const server = await fake();
process.env.CORTAD_API_KEY = KEY;
process.env.CORTAD_URL = server.origin;
const { deming } = await import("../js/deming.mjs");

const body = JSON.stringify({ id: "c", object: "chat.completion", created: 1, model: "gpt-test", choices: [{ index: 0, message: { role: "assistant", content: "Your claim is open." }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } });
const options = { apiKey: "sk", maxRetries: 0, fetch: async () => new Response(body, { headers: { "content-type": "application/json" } }) };
const bare = new OpenAI(options);
const wrapped = deming.wrap(new OpenAI(options));
const messages = [{ role: "user", content: "Is my claim open?" }];

const median = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1];

async function perOp(rounds, n, op) {
  const samples = [];
  for (let r = 0; r < rounds; r++) {
    const t = process.hrtime.bigint();
    for (let i = 0; i < n; i++) await op();
    samples.push(Number(process.hrtime.bigint() - t) / n);
  }
  return median(samples);
}

const turnOnly = () => deming.begin({ user: "u", conversation: "c", input: "q" }).end("a");
const call = (client) => async () => {
  const turn = deming.begin({ user: "u", conversation: "c", input: "q" });
  turn.end((await client.chat.completions.create({ model: "gpt-test", messages })).choices[0].message.content);
};

// Bare and wrapped run in alternating rounds, so drift in the machine falls on both alike.
async function added(rounds, n) {
  const plain = [];
  const extra = [];
  for (let r = 0; r < rounds; r++) {
    const a = await perOp(1, n, call(bare));
    const b = await perOp(1, n, call(wrapped));
    plain.push(a);
    extra.push(b - a);
  }
  return { plain: median(plain), extra: median(extra) };
}

// A person named inside a turn, as an app does after sign-in: an id and one trait, a new person every
// call, so the people held are full and turning over, the costliest case. The same loop without the
// identify call is the bare side.
function inTurn(n, op) {
  let ns;
  deming.run(() => {
    const t = process.hrtime.bigint();
    for (let i = 0; i < n; i++) op(i);
    ns = Number(process.hrtime.bigint() - t) / n;
  });
  return ns;
}
let person = 0;
const named = () => deming.identify(`member-${person++}`, { plan: "pro" });
const unnamed = () => `member-${person++}`;
function identifyAdded(rounds, n) {
  inTurn(n, named);
  return median(Array.from({ length: rounds }, () => inTurn(n, named) - inTurn(n, unnamed)));
}

// The longest the app waits for its event loop while one turn of ten calls, 17 MiB of words a person
// might send, is read, masked and sent, to a server that only drains it so its parsing is not counted;
// with CORTAD_MASK=health too.
function longTurn() {
  const words = "Review the note for jane@example.com and call +1 415 555 0100 about invoice 4111 1111 1111 1111. ";
  const utf8 = (v) => new TextEncoder().encode(JSON.stringify(v));
  const calls = Array.from({ length: 10 }, (_, i) => {
    const sent = utf8({ model: "gpt-test", messages: Array.from({ length: 400 }, (_, k) => ({ role: k % 2 ? "assistant" : "user", content: `${words.repeat(40)}${i}-${k}` })) });
    const got = utf8({ choices: [{ message: { role: "assistant", content: words }, finish_reason: "stop" }] });
    return { provider: "openai", host: "api.openai.com", api: "openai.chat", path: "/v1/chat/completions", start: 0, end: 1, http: { sent: [sent], got: [got], status: 200, type: "application/json", bytes: 0 } };
  });
  return { id: "long", auto: true, start: 0, finish: 1, calls };
}
async function stall(health) {
  const sink = createServer((req, res) => req.resume().on("end", () => res.writeHead(202).end()));
  await new Promise((r) => sink.listen(0, "127.0.0.1", r));
  const wire = new Wire({ endpoint: `http://127.0.0.1:${sink.address().port}/api/v1/turns`, key: KEY, sdk: "bench", release: null, health });
  wire.push("turns", longTurn());
  let last = performance.now();
  let most = 0;
  const tick = setInterval(() => { const now = performance.now(); most = Math.max(most, now - last); last = now; }, 1);
  await wire.flush();
  clearInterval(tick);
  sink.close();
  return Math.round(most);
}
// A shared runner's noise lands on one reading, a regression on every one: a wait over its budget is
// measured again, up to twice, and only the shortest counts.
const dispatcher = createServer(() => {});
const dispatch = () => original.call(dispatcher, "request", Object.assign(new EventEmitter(), { headers: {} }), Object.assign(new EventEmitter(), { once() {} }));
const dispatchNs = () => { const t = process.hrtime.bigint(); for (let i = 0; i < 50_000; i++) dispatch(); return Number(process.hrtime.bigint() - t) / 50_000; };
dispatchNs();
const scale = Math.max(1, median(Array.from({ length: 15 }, dispatchNs)) / REFERENCE_NS);
const budget = (k) => Math.round(BUDGET_NS[k] * scale);
const stallBudget = (k) => Math.round(BUDGET_STALL_MS[k] * scale);

const held = {};
for (const k of Object.keys(BUDGET_STALL_MS)) {
  held[k] = await stall(k === "health");
  for (let retry = 0; retry < 2 && held[k] > stallBudget(k); retry++) held[k] = Math.min(held[k], await stall(k === "health"));
}

await added(3, 2_000);
const turn = await perOp(15, 20_000, turnOnly);
const { plain, extra } = await added(31, 2_000);
const identify = identifyAdded(31, 20_000);

const figures = { turn: Math.round(turn), call: Math.round(extra), identify: Math.round(identify) };
// A shared runner's noise lands on one reading, a regression on every one: a figure over its budget is
// measured again, up to twice, and only the lowest counts.
const MEASURE = { turn: () => perOp(15, 20_000, turnOnly), call: async () => (await added(31, 2_000)).extra, identify: async () => identifyAdded(31, 20_000) };
for (let retry = 0; retry < 2; retry++) {
  for (const k of Object.keys(BUDGET_NS).filter((k) => figures[k] > budget(k))) figures[k] = Math.min(figures[k], Math.round(await MEASURE[k]()));
}
await deming.flush();
await server.close();

console.log(`begin and end: ${figures.turn} ns per turn`);
console.log(`a wrapped model call: ${figures.call} ns more than the bare SDK (${Math.round(plain)} ns per bare call)`);
console.log(`identify inside a turn: ${figures.identify} ns`);
console.log(`the event loop held at most ${held.plain} ms while a 17 MiB turn was masked and sent, ${held.health} ms with CORTAD_MASK=health`);
if (scale > 1.05) console.log(`this machine dispatches a request ${scale.toFixed(1)} times slower than the reference, so each budget is ${scale.toFixed(1)} times larger`);
for (const k of Object.keys(held).filter((k) => held[k] > stallBudget(k))) {
  console.error(`over budget: the event loop held ${held[k]} ms > ${stallBudget(k)} ms (${k})`);
  process.exitCode = 1;
}
const over = Object.keys(BUDGET_NS).filter((k) => figures[k] > budget(k));
if (over.length) {
  console.error(`over budget: ${over.map((k) => `${k} ${figures[k]} ns > ${budget(k)} ns`).join(", ")}`);
  process.exitCode = 1;
}
