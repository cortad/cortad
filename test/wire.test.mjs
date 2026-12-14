import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import { encode } from "../js/encode.mjs";
import { Wire, digester } from "../js/wire.mjs";
import { KEY, fake } from "./fake.mjs";

// Cortad down, failing or refusing the key never reaches the app: flush always resolves, failed
// batches wait with backoff, and a refused key turns Deming off.

let server;
before(async () => { server = await fake(); });
after(() => server.close());

const turn = (n = 1) => ({ id: `t${n}`, start: 1, finish: 2, input: "q", output: "a", calls: [] });
const wireTo = (endpoint) => new Wire({ endpoint, key: KEY, sdk: "test", release: "abc" });

test("ids leave as the digests every runtime makes: an HMAC keyed with the API key", async () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/ids.json", import.meta.url), "utf8"));
  const digest = digester(fixture.key);
  assert.deepEqual(await Promise.all(fixture.ids.map((c) => digest(c.kind, c.id))), fixture.ids.map((c) => c.digest));
});

test("Cortad unreachable: flush resolves and the turn waits with backoff", async () => {
  const wire = wireTo("http://127.0.0.1:9/api/v1/turns");
  wire.push("turns", turn());
  await wire.flush();
  assert.equal(wire.turns.length, 1);
  assert.ok(wire.backoff >= 1000);
  clearTimeout(wire.timer);
});

test("Cortad answers 500 then recovers: the same turn is sent once it can be", async () => {
  const wire = wireTo(`${server.origin}/api/v1/turns`);
  server.state.cortad = 500;
  wire.push("turns", turn(7));
  await wire.flush();
  assert.equal(wire.turns.length, 1);
  server.state.cortad = 202;
  wire.backoff = 0;
  await wire.flush();
  assert.equal(wire.turns.length, 0);
  assert.equal(server.batches.at(-1).body.turns[0].id, "t7");
  assert.equal(server.batches.at(-1).body.release, "abc");
});

test("a refused key turns Deming off and drops what waits", async () => {
  const wire = wireTo(`${server.origin}/api/v1/turns`);
  server.state.cortad = 401;
  const warn = console.warn;
  const said = [];
  console.warn = (m) => said.push(m);
  wire.push("turns", turn());
  await wire.flush();
  console.warn = warn;
  server.state.cortad = 202;
  assert.equal(wire.refused, true);
  assert.equal(said.length, 1);
  wire.push("turns", turn(2));
  assert.equal(wire.turns.length, 0);
});

test("with health on, a turn leaves marked and masked for health, and its hidden words never leave", async () => {
  const wire = new Wire({ endpoint: `${server.origin}/api/v1/turns`, key: KEY, sdk: "test", release: "abc", health: true });
  wire.push("turns", { ...turn(9), input: "Hi, my name is Jane Doe, DOB 03/14/1950", output: "Okafor, your refill is ready.", hidden: new Set(["Okafor"]), properties: { plan: "care" } });
  wire.push("signals", { turn: "t9", name: "thumbs_down", comment: "Dr. Okafor was wrong", at: 1 });
  await wire.flush();
  const { body } = server.batches.at(-1);
  assert.equal(body.turns[0].mask, "health");
  assert.equal(body.turns[0].input, "Hi, my name is [redacted:name], DOB [redacted:date]");
  assert.equal(body.turns[0].output, "[redacted:hidden], your refill is ready.");
  assert.equal(body.signals[0].comment, "Dr. [redacted:name] was wrong");
  assert.equal(body.turns[0].hidden, undefined);
});

test("with health off, a turn leaves unmarked and names stay", async () => {
  const wire = wireTo(`${server.origin}/api/v1/turns`);
  wire.push("turns", { ...turn(10), input: "my name is Jane Doe" });
  await wire.flush();
  const [sent] = server.batches.at(-1).body.turns;
  assert.equal(sent.mask, undefined);
  assert.equal(sent.input, "my name is Jane Doe");
});

test("the buffer keeps the newest and counts what it dropped", () => {
  const wire = wireTo("http://127.0.0.1:9/api/v1/turns");
  for (let i = 0; i < 10_006; i++) wire.push("turns", turn(i));
  assert.equal(wire.turns.length, 10_000);
  assert.equal(wire.turns[0].id, "t6");
  assert.equal(wire.dropped, 6);
  clearTimeout(wire.timer);
});

test("any value an app passes encodes without throwing", () => {
  const loop = { name: "loop" };
  loop.self = loop;
  const text = encode({ loop, big: 10n, bytes: new Uint8Array(5), when: new Date(0), map: new Map([["a", 1]]), fn() {}, nan: NaN, long: "x".repeat(70_000) });
  const back = JSON.parse(text);
  assert.equal(back.loop.self, "[circular]");
  assert.equal(back.big, "10");
  assert.deepEqual(back.bytes, { bytes: 5 });
  assert.equal(back.when, "1970-01-01T00:00:00.000Z");
  assert.deepEqual(back.map, { a: 1 });
  assert.equal("fn" in back, false);
  assert.equal(back.nan, null);
  assert.match(back.long, /\[cut 4464 characters\]$/);
});

test("with no key every call does nothing and wrap hands back the client untouched", () => {
  const script = `
    import { deming } from ${JSON.stringify(new URL("../js/deming.mjs", import.meta.url).href)};
    const create = () => 1;
    const client = { chat: { completions: { create } } };
    const same = deming.wrap(client) === client && client.chat.completions.create === create;
    const turn = deming.begin({ user: "u" });
    turn.end("a");
    deming.signal(turn.id, "thumbs_down", null);
    deming.identify("u", null);
    await deming.flush();
    process.stdout.write(JSON.stringify({ same, id: typeof turn.id }));`;
  const env = { ...process.env };
  delete env.CORTAD_API_KEY;
  const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" }));
  assert.deepEqual(out, { same: true, id: "string" });
});

// The token /v1/traces checks (ingest/auth.ts tracesKey), here for the test key; Python gives the same.
const TRACES_TOKEN = "ct_trc_TESTKEY1.f9781c3430a08fc138db82d83c85ce438d09926c2227acfe8aff374e8469b50d";

test("otlp gives an exporter the traces endpoint and a token worth traces alone, and null while Deming is off", () => {
  const script = `
    import { deming } from ${JSON.stringify(new URL("../js/deming.mjs", import.meta.url).href)};
    process.stdout.write(JSON.stringify(deming.otlp()));`;
  const run = (env) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" }));
  assert.deepEqual(run({ ...process.env, CORTAD_API_KEY: KEY, CORTAD_URL: server.origin }), { url: `${server.origin}/api/v1/traces`, headers: { Authorization: `Bearer ${TRACES_TOKEN}` } });
  const env = { ...process.env };
  delete env.CORTAD_API_KEY;
  assert.equal(run(env), null);
});

test("ids gives every span the conversation, person and visit of the app's span it starts under, and keeps a span's own", async () => {
  const { context, trace } = await import("@opentelemetry/api");
  const { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } = await import("@opentelemetry/sdk-trace-base");
  const { deming } = await import("../js/deming.mjs");
  const exporter = new InMemorySpanExporter();
  const tracer = new BasicTracerProvider({ spanProcessors: [deming.ids, new SimpleSpanProcessor(exporter)] }).getTracer("app");
  const root = tracer.startSpan("POST /chat", { attributes: { "gen_ai.conversation.id": "chat-7", "user.id": "customer-42", "cortad.visit": "01938f2a-7b3c" } });
  const step = tracer.startSpan("step", {}, trace.setSpan(context.active(), root));
  const chat = tracer.startSpan("chat", { attributes: { "user.id": "someone-else" } }, trace.setSpan(context.active(), step));
  for (const s of [chat, step, root]) s.end();
  const [c, st] = exporter.getFinishedSpans();
  assert.deepEqual([st.attributes["gen_ai.conversation.id"], st.attributes["cortad.visit"]], ["chat-7", "01938f2a-7b3c"]);
  assert.deepEqual([c.attributes["gen_ai.conversation.id"], c.attributes["user.id"]], ["chat-7", "someone-else"]);
});

test("CORTAD_MASK=health and deming.hide mask a turn the app began, a misspelled CORTAD_MASK turns health on with a warning", async () => {
  const script = `
    import { deming } from ${JSON.stringify(new URL("../js/deming.mjs", import.meta.url).href)};
    const turn = deming.begin({ input: "Hi, my name is Ana Ruiz. Ruiz is my surname." });
    deming.hide("Ana Ruiz", ["  "], 7);
    turn.end("Ruiz, your results are in.");
    deming.hide("results");
    await deming.flush();`;
  const run = async (mask) => {
    const before = server.batches.length;
    const { stderr } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, CORTAD_API_KEY: KEY, CORTAD_URL: server.origin, CORTAD_MASK: mask } });
    assert.equal(server.batches.length, before + 1);
    return { sent: server.batches.at(-1).body.turns[0], stderr };
  };
  const health = await run("health");
  assert.equal(health.sent.mask, "health");
  assert.equal(health.sent.input, "Hi, my name is [redacted:name]. [redacted:hidden] is my surname.");
  assert.equal(health.sent.output, "[redacted:hidden], your results are in.", "hide after the turn ended changes nothing");
  assert.equal(health.stderr, "cortad: hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.\n");
  const misspelled = await run(" Helth ");
  assert.equal(misspelled.sent.mask, "health");
  assert.match(misspelled.stderr, /CORTAD_MASK is set but is not "health", so health masking is on anyway\. Set it to health to silence this, or unset it to turn masking off\./);
  const off = await run("");
  assert.equal(off.sent.mask, undefined);
  assert.equal(off.sent.input, "Hi, my name is [redacted:hidden]. [redacted:hidden] is my surname.");
});

test("hide warns once outside a request and once past its limits, and the 100 phrases it holds are masked", async () => {
  const script = `
    import { deming } from ${JSON.stringify(new URL("../js/deming.mjs", import.meta.url).href)};
    deming.hide("Ana Ruiz");
    deming.hide("Ana Ruiz");
    const names = Array.from({ length: 105 }, (_, i) => "Patient" + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)));
    const turn = deming.begin({ input: names.join(" ") });
    deming.hide(names);
    deming.hide("x".repeat(201));
    turn.end("ok");
    await deming.flush();`;
  const { stderr } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, CORTAD_API_KEY: KEY, CORTAD_URL: server.origin } });
  assert.equal(stderr, [
    "cortad: hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.",
    "cortad: hide holds at most 100 phrases of 200 characters; the rest are not masked.",
    "",
  ].join("\n"));
  const input = server.batches.at(-1).body.turns[0].input.split(" ");
  assert.equal(input.filter((w) => w === "[redacted:hidden]").length, 100);
});

test("CORTAD_URL that is not Cortad turns Deming off", () => {
  const script = `
    import { deming } from ${JSON.stringify(new URL("../js/deming.mjs", import.meta.url).href)};
    const client = { chat: { completions: { create: () => 1 } } };
    process.stdout.write(String(deming.wrap(client).chat.completions.create.name));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, CORTAD_API_KEY: KEY, CORTAD_URL: "https://evil.example" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(out, "create");
});

test("a key that is not a Cortad API key turns Deming off", () => {
  const script = `
    import { deming } from ${JSON.stringify(new URL("../js/deming.mjs", import.meta.url).href)};
    const client = { chat: { completions: { create: () => 1 } } };
    process.stdout.write(String(deming.wrap(client).chat.completions.create.name));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, CORTAD_API_KEY: "sk-live-abc" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(out, "create");
});

test("a wrong key is refused by the signature check", async () => {
  const wire = new Wire({ endpoint: `${server.origin}/api/v1/turns`, key: `${KEY.slice(0, 15)}not-the-key`, sdk: "test", release: "abc" });
  const warn = console.warn;
  console.warn = () => {};
  wire.push("turns", turn());
  await wire.flush();
  console.warn = warn;
  assert.equal(wire.refused, true);
});
