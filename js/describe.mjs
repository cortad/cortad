import { createHash } from "node:crypto";
import { allowed, extOf, listFiles, readText } from "./files.mjs";
import { EVALS, LIMITS, RULES, STACK, TESTS, TOOLING, family } from "./rules.mjs";
import { mask } from "./masking.mjs";
import { personal } from "./pii.mjs";
import { analyse } from "./spans.mjs";

// The preview of a project's AI: the lines of its files that say what the AI is meant to do, each
// masked for secrets, with the stack around them. Reads only; sends and writes nothing.

export const KINDS = ["model", "prompt", "tool", "rule", "eval"];
const GROUPS = ["frameworks", "ai", "tracing", "replay"];
const BATCH = 64;
const README = /^readme(?:\.(?:md|markdown|rst|txt))?$/i;

const bytes = (s) => Buffer.byteLength(s);
const trim = (s) => s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
export const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export async function describe(root) {
  const paths = (await listFiles(root)).filter(allowed);
  const entries = [];
  const models = [];
  const aiLanguages = new Set();
  const counts = new Map();
  const stack = Object.fromEntries(GROUPS.map((g) => [g, new Set()]));
  const about = { description: "", python: "", readme: "" };
  const sites = new Map();
  // Tests mock the AI rather than describe it, and the root's scripts and run reports are tooling
  // around it; an eval is the exception.
  const analysed = (path) => family(extOf(path)) && !((TESTS.test(path) || TOOLING.test(path)) && !EVALS.test(path));
  const wanted = (path) => analysed(path) || STACK.some((s) => s.files.test(path)) || README.test(path);

  for (let i = 0; i < paths.length; i += BATCH) {
    const batch = paths.slice(i, i + BATCH);
    const texts = await Promise.all(batch.map((path) => (wanted(path) ? readText(root, path) : null)));
    batch.forEach((path, k) => {
      const text = texts[k];
      if (text === null) return;
      for (const rule of STACK) if (rule.files.test(path) && (!rule.source || analysed(path)) && rule.re.test(text)) stack[rule.group].add(rule.label);
      if (!path.includes("/")) aboutFrom(path, text, about);
      if ((analysed(path) && family(extOf(path)).name !== "data") || README.test(path) || path === "package.json") votesFrom(path, text, sites);
      const ext = extOf(path);
      const fam = analysed(path) ? family(ext) : null;
      if (!fam) return;
      const language = RULES.languages[ext];
      if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
      const found = analyse(path, text, fam);
      if (!found) return;
      for (const id of found.models) if (!models.includes(id)) models.push(id);
      if (found.ai && language) aiLanguages.add(language);
      entries.push(...entriesOf(path, text, found.spans));
    });
  }

  const left = fit(entries);
  const languages = aiLanguages.size ? [...aiLanguages] : [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([l]) => l);
  const aboutText = mask([...new Set([about.description, about.python, about.readme].filter(Boolean))].join("\n\n"));
  const masked = entries.flatMap((e) => e.found.map((f) => ({ name: f.name, path: e.path, line: f.line })));
  const people = entries.flatMap((e) => personal(e.text).map((p) => ({ name: p.label, path: e.path, line: e.lines[0] + lineOf(e.text, p.index) })));
  const preview = {
    version: 1,
    rules: RULES.version,
    about: aboutText.text,
    ...siteOf(sites),
    stack: { languages: languages.sort(), ...Object.fromEntries(GROUPS.map((g) => [g, [...stack[g]].sort()])) },
    entries: entries.map((e, n) => ({ id: `e${n + 1}`, kinds: e.kinds, path: e.path, lines: e.lines, text: e.text })),
    picked: {},
  };
  for (const e of preview.entries) preview.picked[e.id] = digest(e.text);
  return { preview, models, masked: [...aboutText.found.map((f) => ({ name: f.name, path: "about", line: f.line + 1 })), ...masked], personal: people, left, files: paths.length };
}

const lineOf = (text, index) => { let n = 0; for (let i = text.indexOf("\n"); i >= 0 && i < index; i = text.indexOf("\n", i + 1)) n++; return n; };

function entriesOf(path, text, spans) {
  const lines = text.split("\n");
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const [start, end, kind] of spans) {
    const last = merged.at(-1);
    if (last && start <= last.end + 1) { last.end = Math.max(last.end, end); last.kinds.add(kind); }
    else merged.push({ start, end, kinds: new Set([kind]) });
  }
  return merged.map(({ start, end, kinds }) => {
    let stop = capped(lines, start, end);
    while (stop > start && /^[ \t]*$/.test(lines[stop - 1])) stop--;
    const { text: body, found } = mask(lines.slice(start - 1, stop).join("\n"));
    return { kinds: KINDS.filter((k) => kinds.has(k)), path, lines: [start, stop], text: body, found: found.map((f) => ({ name: f.name, line: start + f.line })) };
  });
}

function capped(lines, start, end) {
  let size = 0;
  for (let k = start; k <= end; k++) {
    size += bytes(lines[k - 1]) + 1;
    if (size > LIMITS.entryBytes && k > start) return k - 1;
  }
  return end;
}

// Keeps the preview under its limit by leaving out the largest entries, eval files first.
function fit(entries) {
  let total = entries.reduce((n, e) => n + bytes(e.text), 0);
  let left = 0;
  while (total > LIMITS.previewBytes) {
    const evals = entries.filter((e) => e.kinds.length === 1 && e.kinds[0] === "eval");
    const pool = evals.length ? evals : entries;
    const largest = pool.reduce((a, b) => (bytes(b.text) > bytes(a.text) ? b : a));
    entries.splice(entries.indexOf(largest), 1);
    total -= bytes(largest.text);
    left++;
  }
  return left;
}

// The product's own site, for the company it belongs to: the domain the code and README name, counted
// higher near CORS, origin and site-address settings and for each of its own hosts, leaving out
// hosting, providers, registries, placeholders and data files. The homepage field counts for more.
const SITES = RULES.sites;
const IGNORE = new Set(SITES.ignore);
const SECOND = new Set(SITES.second);
const NEAR = new RegExp(SITES.near, "i");
const URLS = /https?:\/\/([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

function domainOf(host) {
  const labels = host.toLowerCase().replace(/^www\./, "").split(".");
  const keep = labels.length > 2 && labels.at(-1).length === 2 && SECOND.has(labels.at(-2)) ? 3 : 2;
  const domain = labels.slice(-keep).join(".");
  return IGNORE.has(domain) || SITES.ignoreEndings.some((e) => domain.endsWith(e)) ? null : domain;
}

function votesFrom(path, text, sites) {
  const vote = (host, n) => {
    const d = domainOf(host);
    if (!d) return;
    const s = sites.get(d) ?? { votes: 0, hosts: new Set() };
    s.votes += n;
    s.hosts.add(host.toLowerCase().replace(/^www\./, ""));
    sites.set(d, s);
  };
  let near = 0;
  for (const line of text.split("\n")) {
    near = NEAR.test(line) ? SITES.nearLines : Math.max(0, near - 1);
    for (const m of line.matchAll(URLS)) vote(m[1], near ? SITES.nearWeight : 1);
  }
  if (path === "package.json") {
    try { const home = JSON.parse(text).homepage; if (typeof home === "string") for (const m of home.matchAll(URLS)) vote(m[1], SITES.homepageWeight); } catch { /* not JSON */ }
  }
}

function siteOf(sites) {
  const score = ([, s]) => s.votes + SITES.hostWeight * (s.hosts.size - 1);
  const [best] = [...sites].sort((a, b) => score(b) - score(a) || (a[0] < b[0] ? -1 : 1));
  return best && score(best) >= SITES.least ? { site: best[0] } : {};
}

function aboutFrom(path, text, about) {
  if (path === "package.json") {
    try { const d = JSON.parse(text).description; if (typeof d === "string") about.description = trim(d); } catch { /* not JSON */ }
  } else if (path === "pyproject.toml") {
    about.python = trim(/^description[ \t]*=[ \t]*"([^"\n]*)"/m.exec(text)?.[1] ?? "");
  } else if (README.test(path)) {
    about.readme = firstParagraph(text);
  }
}

function firstParagraph(text) {
  for (const block of text.split(/\n[ \t]*\n/)) {
    const t = block.replace(/[ \t\n]+/g, " ").replace(/^ /, "").replace(/ $/, "");
    if (!t || /^(?:#|<|!\[|\[!\[|---|```|\||>|=|\.\.)/.test(t)) continue;
    if ((t.match(/[A-Za-z]/g) ?? []).length < 40) continue;
    return [...t].slice(0, 600).join("");
  }
  return "";
}
