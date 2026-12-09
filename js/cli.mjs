#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Stop, VERSION, apiOf, openSession, post, readSession, writePrivate } from "./api.mjs";
import { KINDS, describe } from "./describe.mjs";
import { previewHistory, sendHistory } from "./history.mjs";
import { send } from "./send.mjs";
import { verify } from "./verify.mjs";

const WORDS = JSON.parse(readFileSync(new URL("../words.json", import.meta.url), "utf8"));
const RUN = "npx -y cortad";
const CODE = /^[A-Z2-9]{8}$/;

const say = (template, vars = {}) => template.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : k === "run" ? RUN : all));
const out = (line = "") => process.stdout.write(`${line}\n`);
const table = (rows) => { const w = Math.max(...rows.map(([k]) => k.length)) + 2; for (const [k, v] of rows) out(`  ${k.padEnd(w)}${v}`); };
const list = (items, most = 4) => items.slice(0, most).join(", ") + (items.length > most ? `, ${say(WORDS.describe.more, { n: items.length - most })}` : "");

async function runDescribe(root, code) {
  if (code !== undefined) {
    code = code.trim().toUpperCase();
    if (!CODE.test(code)) throw new Stop("code");
    await openSession(root, apiOf(process.env.CORTAD_URL), code);
  } else {
    await readSession(root).catch(() => { throw new Stop("code"); });
  }
  const found = await describe(root);
  await writePrivate(root, "deming.json", `${JSON.stringify(found.preview, null, 2)}\n`);
  printDescribe(found);
}

function printDescribe({ preview, models, masked, left }) {
  const W = WORDS.describe;
  out(W.head);
  out();
  const rows = [];
  if (models.length) rows.push([W.models, list(models, 6)]);
  for (const kind of KINDS) {
    const where = preview.entries.filter((e) => e.kinds.includes(kind)).map((e) => `${e.path}:${e.lines[0]}-${e.lines[1]}`);
    if (where.length) rows.push([W.kinds[kind], list(where)]);
  }
  const { languages, frameworks, ai, tracing, replay } = preview.stack;
  const stack = [...new Set([...languages.map((l) => WORDS.languages[l] ?? l), ...frameworks, ...ai, ...tracing, ...replay])];
  if (stack.length) rows.push([W.stack, stack.join(", ")]);
  if (masked.length) rows.push([W.masked, say(masked.length === 1 ? W.maskedOne : W.maskedMany, { n: masked.length, where: `${masked[0].path}:${masked[0].line}` })]);
  if (rows.length) table(rows);
  if (left) { out(); out(say(W.left, { n: left })); }
  out();
  if (!preview.entries.length) { out(say(W.empty)); out(`  ${W.example}`); return; }
  out(W.edit);
  out();
  out(say(W.next));
}

async function runSend(root) {
  const { next } = await send(root);
  out(WORDS.send.head);
  if (next) { out(); out(say(WORDS.send.next, { next })); }
}

async function runVerify(root) {
  const W = WORDS.verify;
  const { lines, unwrapped } = await verify(root);
  out(W.found);
  for (const l of lines.slice(0, 8)) out(`  ${l.path}:${l.line}  ${l.what}`);
  if (unwrapped.length) {
    out();
    out(W.unwrapped);
    for (const c of unwrapped.slice(0, 8)) out(`  ${c.path}:${c.line}  ${c.what}`);
  }
  out();
  out(W.verified);
  out(W.finish);
}

const day = (iso) => iso.slice(0, 10);
const oneLine = (text, most = 100) => { const t = text.replace(/\s+/g, " ").trim(); return t.length > most ? `${t.slice(0, most - 3)}...` : t; };

// The app's past conversations from the agent's export on stdin. --preview reads them and sends nothing.
async function runHistory(root, args) {
  const W = WORDS.history;
  const count = (key, n) => say(W[`${key}${n === 1 ? "One" : "Many"}`], { n });
  if (args.includes("--preview")) {
    const p = await previewHistory(process.stdin);
    if (!p.conversations) throw new Stop("historyEmpty");
    out(say(W.preview, { messages: count("message", p.messages), conversations: count("conversation", p.conversations), from: day(p.from), to: day(p.to) }));
    out(W.sample);
    for (const m of p.first.messages.slice(0, 6)) out(`  ${m.role.padEnd(10)}${oneLine(m.text)}`);
    if (p.masked) out(count("masked", p.masked));
    if (p.skipped) out(count("skipped", p.skipped));
    out();
    out(W.previewNext);
    return;
  }
  const code = args[0]?.trim().toUpperCase();
  if (!code || !CODE.test(code)) throw new Stop("historyCode");
  const session = await openSession(root, apiOf(process.env.CORTAD_URL), code);
  const r = await sendHistory(process.stdin, session);
  out(count("sent", r.taken));
  if (r.already) out(count("already", r.already));
  if (r.full || r.over) out(W.full);
  if (r.masked) out(count("masked", r.masked));
  if (r.skipped) out(count("skipped", r.skipped));
}

// The page tag for session replay, with a public key made for this account; given the app's address,
// the key answers that site alone.
async function runReplay(root, site) {
  const session = await readSession(root);
  const { tag } = await post(session.api, "/v1/setup/replay", site ? { site } : {}, session.session);
  out(tag);
  out(WORDS.replay.add);
}

function fail(e) {
  if (!(e instanceof Stop)) throw e;
  const E = WORDS.errors;
  process.stderr.write(`${say(E[e.key] ?? e.key, e.vars)}\n`);
  if (e.key === "secrets") {
    for (const h of e.vars.held) process.stderr.write(`  ${h.where}  (${h.name})\n`);
    process.stderr.write(`${say(E.secretsFix)}\n`);
  }
  process.exitCode = 1;
}

const [command, ...args] = process.argv.slice(2);
const root = process.cwd();
const commands = { describe: () => runDescribe(root, args[0]), send: () => runSend(root), verify: () => runVerify(root), replay: () => runReplay(root, args[0]), "send-history": () => runHistory(root, args) };
if (command === "--version" || command === "-v") out(VERSION);
else if (commands[command]) await commands[command]().catch(fail);
else { process.stderr.write(`${say(WORDS.errors.usage)}\n`); process.exitCode = command ? 2 : 0; }
