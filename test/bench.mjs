import OpenAI from "openai";
import { KEY, fake } from "./fake.mjs";

// What Deming adds to a request, measured: begin and end alone, and a model call through the real
// OpenAI SDK with and without wrap (the network replaced by a canned answer, so only code is timed).
// Exits 1 when a figure is over its budget. Budgets sit well above the measured figures in the
// README, so only a real regression trips them.

const BUDGET_NS = { turn: 2_000, call: 10_000 };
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

await added(3, 2_000);
const turn = await perOp(15, 20_000, turnOnly);
const { plain, extra } = await added(31, 2_000);
await deming.flush();
await server.close();

const figures = { turn: Math.round(turn), call: Math.round(extra) };
console.log(`begin and end: ${figures.turn} ns per turn`);
console.log(`a wrapped model call: ${figures.call} ns more than the bare SDK (${Math.round(plain)} ns per bare call)`);
const over = Object.keys(BUDGET_NS).filter((k) => figures[k] > BUDGET_NS[k]);
if (over.length) {
  console.error(`over budget: ${over.map((k) => `${k} ${figures[k]} ns > ${BUDGET_NS[k]} ns`).join(", ")}`);
  process.exitCode = 1;
}
