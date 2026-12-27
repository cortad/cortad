#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { add } from "./add.mjs";
import { Stop, VERSION, apiOf, openSession, post, readSession, writePrivate } from "./api.mjs";
import { KINDS, describe } from "./describe.mjs";
import { healthMask } from "./health.mjs";
import { previewHistory, sendHistory } from "./history.mjs";
import { remove } from "./remove.mjs";
import { send } from "./send.mjs";
import { verify } from "./verify.mjs";

const WORDS = JSON.parse(readFileSync(new URL("../words.json", import.meta.url), "utf8"));
// The next command at this same version: a bare `npx cortad` can run an older copy npx kept.
const RUN = `npx -y cortad@${VERSION}`;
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

function printDescribe({ preview, models, masked, personal, left }) {
  const W = WORDS.describe;
  out(W.head);
  out();
  const rows = [];
  if (models.length) rows.push([W.models, list(models, 6)]);
  if (preview.site) rows.push([W.site, preview.site]);
  for (const kind of KINDS) {
    const where = preview.entries.filter((e) => e.kinds.includes(kind)).map((e) => `${e.path}:${e.lines[0]}-${e.lines[1]}`);
    if (where.length) rows.push([W.kinds[kind], `${where.length}: ${list(where)}`]);
  }
  const { languages, frameworks, ai, tracing, replay } = preview.stack;
  const stack = [...new Set([...languages.map((l) => WORDS.languages[l] ?? l), ...frameworks, ...ai, ...tracing, ...replay])];
  if (stack.length) rows.push([W.stack, stack.join(", ")]);
  if (masked.length) rows.push([W.masked, say(masked.length === 1 ? W.maskedOne : W.maskedMany, { n: masked.length, where: `${masked[0].path}:${masked[0].line}` })]);
  if (preview.entries.length) rows.push([W.personal, personalOf(personal)]);
  if (rows.length) table(rows);
  if (left) { out(); out(say(W.left, { n: left })); }
  out();
  if (!preview.entries.length) { out(say(W.empty)); out(`  ${W.example}`); return; }
  out(W.edit);
  out();
  out(say(W.next));
}

// Each kind of personal detail in the preview: how many, and where the first is.
function personalOf(found) {
  if (!found.length) return WORDS.describe.personalNone;
  const kinds = [...new Set(found.map((f) => f.name))];
  return kinds.map((k) => {
    const all = found.filter((f) => f.name === k);
    const [one, many] = WORDS.describe.personalKinds[k];
    return say(WORDS.describe.personalOne, { n: all.length, kind: all.length === 1 ? one : many, where: `${all[0].path}:${all[0].line}` });
  }).join("; ");
}

async function runSend(root, args) {
  const at = args.indexOf("--site");
  const { next } = await send(root, { site: at >= 0 ? args[at + 1] ?? "" : undefined });
  out(WORDS.send.head);
  if (next) { out(); out(say(WORDS.send.next, { next })); }
}

const MOST_SHOWN = 4;

function runAdd(root, args) {
  const W = WORDS.add;
  const at = args.indexOf("--entry");
  const done = add(root, { entry: at >= 0 ? args[at + 1] : undefined });
  for (const d of done) {
    if (d.stop) { out(say(WORDS.errors[d.stop.key] ?? d.stop.key, d.stop.vars)); continue; }
    if (d.installed) out(say(W.installed, { dir: d.dir, command: d.installed }));
    if (d.installLater) out(say(W.installLater, d));
    out(say(d.edited ? (d.created ? W.created : W.edited) : W.already, d));
    if (d.added?.length) {
      for (const line of d.added.slice(0, MOST_SHOWN)) out(`  + ${line}`);
      if (d.added.length > MOST_SHOWN) out(`  ${say(W.moreLines, { n: d.added.length - MOST_SHOWN })}`);
    }
    if (d.next && d.major && d.major < 15) out(say(W.nextOld, d));
    if (d.edge) out(say(W.edge, d));
    if (d.env) out(say(W.env, d));
    if (d.goRaised) out(say(W.goRaised, d.goRaised));
    if (d.clients?.length) { out(W.goClients); for (const c of d.clients.slice(0, 8)) out(`  ${join(d.dir, c.path).replace(/^\.\//, "")}:${c.line}  ${c.what}: ${c.fix}`); }
  }
  out();
  out(say(done.some((d) => d.clients?.length) ? W.nextClients : W.next));
}

async function runRemove(root) {
  const W = WORDS.remove;
  const d = await remove(root);
  if (d.edited.length) out(say(W.edited, { files: d.edited.join(", ") }));
  if (d.uninstalled.length) out(say(W.uninstalled, { dirs: d.uninstalled.join(", ") }));
  if (d.env.length) out(say(W.env, { files: d.env.join(", ") }));
  if (d.kept.length) out(say(W.kept, { files: d.kept.join(", ") }));
  out(say(d.deleted ? W.deleted : W.notDeleted));
  out(W.done);
}

async function runVerify(root) {
  const W = WORDS.verify;
  const { lines, unwrapped, capture, typechecks, builds = [], goUnwired = [], goUnjoined = [] } = await verify(root);
  out(W.found);
  for (const l of lines.slice(0, 8)) out(`  ${l.path}:${l.line}  ${l.what}`);
  for (const c of capture) out(say(W.capture, { dir: c.dir, libraries: c.libraries.join(", "), delivered: c.delivered ? W.yes : W.no }));
  for (const c of typechecks) out(say(c.passed ? W.typecheckPassed : c.slow ? W.typecheckSlow : W.typecheckElsewhere, c));
  for (const b of builds.filter((x) => x.passed)) out(say(W.goBuilt, b));
  if (goUnwired.length) {
    out();
    out(W.goUnwired);
    for (const c of goUnwired.slice(0, 8)) out(`  ${c.path}:${c.line}  ${c.what}: ${c.fix}`);
  }
  if (goUnjoined.length) {
    out();
    out(W.goUnjoined);
    for (const c of goUnjoined.slice(0, 8)) out(`  ${c.path}:${c.line}  ${c.what}: ${c.fix}`);
  }
  if (unwrapped.length) {
    out();
    out(W.unwrapped);
    for (const c of unwrapped.slice(0, 8)) out(`  ${c.path}:${c.line}  ${c.what}`);
  }
  out();
  out(W.verified);
  out(W.finish);
  out();
  const identified = lines.some((l) => l.what === "deming.identify" || l.what === "cortad.Identify");
  out(say(identified ? W.recommendReplay : W.recommend, { identify: identifyLine(root), run: RUN }));
}

// The line that names a signed-in person, in the language of the files that call the model.
const IDENTIFY = {
  js: '   import { deming } from "cortad";\n   deming.identify(user.id, { plan: user.plan });',
  py: '   from cortad import deming\n   deming.identify(user.id, {"plan": user.plan})',
  go: '   cortad.Identify(r.Context(), user.ID, map[string]any{"plan": user.Plan})',
};
function identifyLine(root) {
  let entries = [];
  try { entries = JSON.parse(readFileSync(join(root, ".cortad", "deming.json"), "utf8")).entries ?? []; } catch {}
  const count = { js: 0, py: 0, go: 0 };
  for (const e of entries) if (e.kinds?.includes("model")) count[/\.py$/.test(e.path) ? "py" : /\.go$/.test(e.path) ? "go" : "js"]++;
  const lang = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
  return IDENTIFY[lang && lang[1] > 0 ? lang[0] : "js"];
}

const day = (iso) => iso.slice(0, 10);
const oneLine = (text, most = 100) => { const t = text.replace(/\s+/g, " ").trim(); return t.length > most ? `${t.slice(0, most - 3)}...` : t; };

// The app's past conversations from the agent's export on stdin. --preview reads them and sends nothing.
async function runHistory(root, args) {
  const W = WORDS.history;
  const count = (key, n) => say(W[`${key}${n === 1 ? "One" : "Many"}`], { n });
  const health = healthMask(process.env.CORTAD_MASK);
  if (args.includes("--preview")) {
    const p = await previewHistory(process.stdin, health);
    if (!p.conversations) throw new Stop("historyEmpty");
    out(say(W.preview, { messages: count("message", p.messages), conversations: count("conversation", p.conversations), from: day(p.from), to: day(p.to) }));
    out(W.sample);
    for (const m of p.first.messages.slice(0, 6)) out(`  ${m.role.padEnd(10)}${oneLine(m.text)}`);
    if (p.masked) out(count("masked", p.masked));
    if (p.health) out(count("health", p.health));
    if (p.skipped) out(count("skipped", p.skipped));
    out();
    out(W.previewNext);
    return;
  }
  const code = args[0]?.trim().toUpperCase();
  if (!code || !CODE.test(code)) throw new Stop("historyCode");
  const key = process.env.CORTAD_API_KEY ?? "";
  if (!key.startsWith("ct_ing_")) throw new Stop("historyKey");
  const session = await openSession(root, apiOf(process.env.CORTAD_URL), code);
  const r = await sendHistory(process.stdin, session, key, health);
  out(count("sent", r.taken));
  if (r.already) out(count("already", r.already));
  if (r.full || r.over) out(W.full);
  if (r.masked) out(count("masked", r.masked));
  if (r.health) out(count("health", r.health));
  if (r.skipped) out(count("skipped", r.skipped));
}

// The page tag for session replay, with a public key made for this account; given the app's address,
// the key answers that site alone.
async function runReplay(root, site) {
  if (site !== undefined) site = siteOf(site);
  const session = await readSession(root);
  const { tag } = await post(session.api, "/v1/setup/replay", site ? { site } : {}, session.session);
  out(tag);
  out(WORDS.replay.add);
}

// The app's address as the person wrote it, with https:// when they left it out.
function siteOf(given) {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `https://${given}`);
    if (/^https?:$/.test(url.protocol) && url.hostname.includes(".")) return url.origin;
  } catch {}
  throw new Stop("replaySite");
}

function fail(e) {
  if (!(e instanceof Stop)) throw e;
  const E = WORDS.errors;
  process.stderr.write(`${say(E[e.key] ?? e.key, e.vars)}\n`);
  if (e.key === "captureFailed") for (const f of e.vars.failed) process.stderr.write(`  ${f.dir}: ${f.what}${f.why ? ` (${f.why})` : ""}\n`);
  if (e.key === "secrets") {
    for (const h of e.vars.held) process.stderr.write(`  ${h.where}  (${h.name})\n`);
    process.stderr.write(`${say(E.secretsFix)}\n`);
  }
  process.exitCode = 1;
}

const [command, ...args] = process.argv.slice(2);
const root = process.cwd();
const commands = { describe: () => runDescribe(root, args[0]), send: () => runSend(root, args), add: async () => runAdd(root, args), verify: () => runVerify(root), remove: () => runRemove(root), replay: () => runReplay(root, args[0]), "send-history": () => runHistory(root, args) };
if (command === "--version" || command === "-v") out(VERSION);
else if ([command, ...args].some((a) => a === "--help" || a === "-h") || command === "help") out(say(WORDS.errors.usage));
else if (commands[command]) await commands[command]().catch(fail);
else { process.stderr.write(`${say(WORDS.errors.usage)}\n`); process.exitCode = command ? 2 : 0; }
