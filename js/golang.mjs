import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Stop } from "./api.mjs";
import { GO_VERSION } from "./version.mjs";

// A Go service: the module pinned with go get, the blank import of its auto package in the file whose
// main starts the server, and cortad.Client() handed to each model client that makes its own HTTP
// client, since Go has no way to watch a client it was not handed. A client add cannot wire is named
// with the line it takes (go/README.md), and verify names a model call made with a context that is
// not its request's, which Go cannot join to the request's turn.

export const GO_MODULE = "github.com/cortad/cortad/go";
const GO_IMPORT = `_ "${GO_MODULE}/auto"`;
const CORTAD_IMPORT = `cortad "${GO_MODULE}"`;
const SERVES = /\b(?:http\.ListenAndServe(?:TLS)?\(|\.ListenAndServe(?:TLS)?\(|\.Run\(|\.Start\(|\.Listen\(|http\.Serve\()/;
const SKIP = /(?:^|\/)(?:vendor|testdata|node_modules|\.[^/]+)(?:\/|$)/;
const MOST_DEPTH = 5;

// Clients that build their own HTTP client, by the import that brings them and the call that makes one.
// wire: how add hands one cortad.Client(): as the first of its options, from the SDK's option package
// or its own, or as the HTTPClient of the config literal it is given.
const CLIENTS = [
  { from: /"(github\.com\/openai\/openai-go(?:\/v\d+)?)"/, call: /\bopenai\.NewClient\(/g, fix: "option.WithHTTPClient(cortad.Client())", wire: "option" },
  { from: /"(github\.com\/anthropics\/anthropic-sdk-go)"/, call: /\banthropic\.NewClient\(/g, fix: "option.WithHTTPClient(cortad.Client())", wire: "option" },
  { from: /"github\.com\/sashabaranov\/go-openai"/, call: /\bopenai\.NewClient\(/g, fix: "build it from openai.DefaultConfig(key) with config.HTTPClient = cortad.Client(), through openai.NewClientWithConfig", never: true },
  { from: /"github\.com\/sashabaranov\/go-openai"/, call: /\bopenai\.(?:DefaultConfig|DefaultAzureConfig)\(/g, fix: "config.HTTPClient = cortad.Client() on the config it returns", after: /\.HTTPClient\s*=\s*cortad\.Client\(/ },
  { from: /"google\.golang\.org\/genai"/, call: /\bgenai\.NewClient\(/g, fix: "HTTPClient: cortad.Client() in its ClientConfig", wire: "config" },
  { from: /"github\.com\/tmc\/langchaingo\/llms\/(?:openai|anthropic|googleai|ollama)"/, call: /\b(?:openai|anthropic|googleai|ollama)\.New\(/g, fix: "openai.WithHTTPClient(cortad.Client())", wire: "own" },
  // A client the app builds itself, as hand-written API wrappers do. Watching one that never calls a
  // model costs nothing: outside a turn nothing is kept.
  { from: /"net\/http"/, call: /&?http\.Client\{/g, fix: "cortad.Client(), or Transport: cortad.Transport(its transport)" },
];

function goFiles(dir, depth = 0, at = "") {
  if (depth > MOST_DEPTH) return [];
  let names = [];
  try { names = readdirSync(join(dir, at), { withFileTypes: true }); } catch { return []; }
  return names.flatMap((e) => {
    const path = at ? `${at}/${e.name}` : e.name;
    if (SKIP.test(path)) return [];
    if (e.isDirectory()) return existsSync(join(dir, path, "go.mod")) ? [] : goFiles(dir, depth + 1, path);
    return e.name.endsWith(".go") && !e.name.endsWith("_test.go") ? [path] : [];
  });
}

/** Each Go module with a file that calls a model, from describe's preview. */
export function goServicesOf(root) {
  let entries = [];
  try { entries = JSON.parse(readFileSync(join(root, ".cortad", "deming.json"), "utf8")).entries ?? []; } catch { return []; }
  const dirs = new Set();
  for (const e of entries) {
    if (!e.kinds?.includes("model") || !e.path?.endsWith(".go")) continue;
    for (let d = dirname(join(root, e.path)); d.startsWith(root); d = dirname(d)) {
      if (existsSync(join(d, "go.mod"))) { dirs.add(d); break; }
      if (d === root) break;
    }
  }
  return [...dirs];
}

/** The package main that starts the server: the one that serves, else the shortest path. */
export function goMainOf(dir) {
  const mains = goFiles(dir).map((path) => ({ path, text: readFileSync(join(dir, path), "utf8") })).filter((f) => /^package main\b/m.test(f.text) && /\bfunc main\(\)/.test(f.text));
  mains.sort((a, b) => Number(SERVES.test(b.text)) - Number(SERVES.test(a.text)) || a.path.length - b.path.length);
  return mains[0] ?? null;
}

/** The file with the blank import, or null when it has it already. */
export const withGoLine = (text) => withGoImport(text, `"${GO_MODULE}/auto"`, GO_IMPORT);

// The file with spec imported, or null when path is imported already.
function withGoImport(text, path, spec) {
  if (text.includes(path)) return null;
  const block = /^import\s*\(\s*$/m.exec(text);
  if (block) return `${text.slice(0, block.index + block[0].length)}\n\t${spec}${text.slice(block.index + block[0].length)}`;
  const single = /^import\s+((?:\w+\s+)?"[^"]+")[ \t]*$/m.exec(text);
  if (single) return `${text.slice(0, single.index)}import (\n\t${single[1]}\n\t${spec}\n)${text.slice(single.index + single[0].length)}`;
  const pkg = /^package\s+\w+.*$/m.exec(text);
  return pkg ? `${text.slice(0, pkg.index + pkg[0].length)}\n\nimport ${spec}${text.slice(pkg.index + pkg[0].length)}` : null;
}

// The name a file imports path under, or null when it does not import it.
function importedAs(text, path) {
  const m = new RegExp(`^\\s*(?:import\\s+)?(\\w+\\s+)?"${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "m").exec(text);
  return m ? (m[1]?.trim() ?? path.split("/").at(-1)) : null;
}

/** The file with cortad.Client() handed to each model client add knows how to wire; the lines it put in. */
export function wiredGo(text) {
  const added = [];
  const edits = [];
  for (const c of CLIENTS) {
    const module = c.wire && c.from.exec(text);
    if (!module) continue;
    for (const m of text.matchAll(c.call)) {
      const open = m.index + m[0].length - 1;
      if (/cortad\.(?:Client|Transport)\(/.test(enclosed(text, open))) continue;
      const rest = text.slice(open + 1);
      if (c.wire === "config") {
        const literal = /^\s*\w+\s*,\s*&genai\.ClientConfig\{/.exec(rest);
        if (literal) edits.push({ at: open + 1 + literal[0].length, line: "HTTPClient: cortad.Client(), " });
        continue;
      }
      const pkg = c.wire === "own" ? m[0].slice(0, m[0].indexOf(".")) : importedAs(text, `${module[1]}/option`) ?? "option";
      if (c.wire === "option" && !importedAs(text, `${module[1]}/option`) && new RegExp(`\\b${pkg}\\.`).test(text)) continue;
      edits.push({ at: open + 1, line: `${pkg}.WithHTTPClient(cortad.Client())${/^\s*\)/.test(rest) ? "" : ", "}`, option: c.wire === "option" && `${module[1]}/option` });
    }
  }
  if (!edits.length) return { text, added };
  edits.sort((a, b) => b.at - a.at);
  for (const e of edits) {
    text = `${text.slice(0, e.at)}${e.line}${text.slice(e.at)}`;
    added.push(e.line.replace(/,\s*$/, ""));
  }
  for (const path of new Set(edits.map((e) => e.option).filter(Boolean))) text = withGoImport(text, `"${path}"`, `"${path}"`) ?? text;
  text = withGoImport(text, `"${GO_MODULE}"`, CORTAD_IMPORT) ?? text;
  return { text, added: added.reverse() };
}

// The request a handler serves, by its parameters: net/http's, gin's, echo's and fiber's.
const SERVING = /\*http\.Request\b|\*gin\.Context\b|\becho\.Context\b|\*fiber\.Ctx\b/;

const DETACHED = /\bcontext\.(?:Background|TODO)\(\)/g;
// A model client's call, up to its first argument: openai-go's and anthropic-sdk-go's services,
// go-openai's Create methods, genai's Models, langchaingo's GenerateContent, Call and llms.Generate*.
const MODEL_CALL = /(?:\.(?:Completions|Responses|Messages|Embeddings|Models)\.(?:New|Generate|Embed)\w*|\.Create(?:ChatCompletion|Completion|Embeddings)\w*|\.GenerateContent|\.Call|\bllms\.Generate\w+)\(\s*/g;
// The name a context is assigned to, directly or through context.WithTimeout and its kin.
const HELD_AS = /(?:^|[\s;])(?:var\s+)?(\w+)(?:\s*,\s*\w+)?\s*:?=\s*(?:context\.With\w+\(\s*)?$/;

/** Model calls a handler makes with a context that is not its request's, so they join no request's turn. */
export function goDetached(dir) {
  const found = [];
  for (const path of goFiles(dir)) {
    const text = readFileSync(join(dir, path), "utf8");
    if (!CLIENTS.some((c) => c.wire && c.from.test(text)) && !/"github\.com\/sashabaranov\/go-openai"/.test(text)) continue;
    for (const m of text.matchAll(DETACHED)) {
      const start = [...text.slice(0, m.index).matchAll(/^func\b/gm)].at(-1)?.index ?? 0;
      const next = /^func\b/m.exec(text.slice(m.index));
      const body = text.slice(start, next ? m.index + next.index : text.length);
      if (!SERVING.test(/^[^{]*/.exec(body)[0]) || !reachesModel(body, m.index - start)) continue;
      found.push({ path, line: text.slice(0, m.index).split("\n").length, what: m[0], fix: "the request's context, such as r.Context()" });
    }
  }
  return found;
}

// Whether the detached context at `at` is the first argument of a model call in this function, as
// written there or through the name it is assigned to.
function reachesModel(body, at) {
  const held = HELD_AS.exec(body.slice(body.lastIndexOf("\n", at) + 1, at))?.[1];
  for (const call of body.matchAll(MODEL_CALL)) {
    const arg = call.index + call[0].length;
    if (arg === at || (held && new RegExp(`^${held}\\s*[,)]`).test(body.slice(arg)))) return true;
  }
  return false;
}

/** The model clients in a module that make their own HTTP client, each with whether it has cortad.Client(). */
export function goClients(dir) {
  const found = [];
  for (const path of goFiles(dir)) {
    const text = readFileSync(join(dir, path), "utf8");
    for (const c of CLIENTS) {
      if (!c.from.test(text)) continue;
      for (const m of text.matchAll(c.call)) {
        const what = m[0].replace(/[({]$/, "");
        const inside = enclosed(text, m.index + m[0].length - 1);
        const next = text.slice(m.index, m.index + 600).split("\n").slice(0, 6).join("\n");
        const ok = !c.never && (c.after ? c.after.test(next) : /cortad\.(?:Client|Transport)\(/.test(inside));
        found.push({ path, line: text.slice(0, m.index).split("\n").length, what, fix: c.fix, ok });
      }
    }
  }
  return found;
}

// The text between an opening bracket and the one that closes it, strings and runes skipped.
function enclosed(text, open) {
  const close = { "(": ")", "{": "}" }[text[open]];
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "`" || ch === "'") { const end = text.indexOf(ch, i + 1); if (end < 0) break; i = end; continue; }
    if (ch === text[open]) depth++;
    else if (ch === close && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open, open + 800);
}

export function addToGo(root, dir) {
  const main = goMainOf(dir);
  if (!main) throw new Stop("noEntry", { dir: shown(root, dir) });
  const done = { dir: shown(root, dir), entry: join(shown(root, dir), main.path).replace(/^\.\//, ""), how: "the main that starts the server", go: true };
  const goLine = () => /^go\s+(\S+)/m.exec(readFileSync(join(dir, "go.mod"), "utf8"))?.[1];
  const before = goLine();
  done.installed = install(dir);
  const after = goLine();
  if (before && after && before !== after) done.goRaised = { dir: done.dir, from: before, to: after };
  const edited = withGoLine(main.text);
  if (edited !== null) {
    writeFileSync(join(dir, main.path), edited);
    spawnSync("gofmt", ["-w", main.path], { cwd: dir, timeout: 30_000 });
    Object.assign(done, { edited: true, added: [GO_IMPORT] });
  }
  for (const path of goFiles(dir)) {
    const { text, added } = wiredGo(readFileSync(join(dir, path), "utf8"));
    if (!added.length) continue;
    writeFileSync(join(dir, path), text);
    spawnSync("gofmt", ["-w", path], { cwd: dir, timeout: 30_000 });
    Object.assign(done, { edited: true, added: [...(done.added ?? []), ...added.map((line) => `${path}: ${line}`)] });
  }
  done.clients = goClients(dir).filter((c) => !c.ok);
  return done;
}

// The module at this version; CORTAD_GO_LOCAL names a checkout to build against instead.
function install(dir) {
  const local = process.env.CORTAD_GO_LOCAL;
  const [cmd, args] = local ? ["go", ["mod", "edit", `-require=${GO_MODULE}@v${GO_VERSION}`, `-replace=${GO_MODULE}=${local}`]] : ["go", ["get", `${GO_MODULE}@v${GO_VERSION}`]];
  const run = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 300_000 });
  if (run.error?.code === "ENOENT") throw new Stop("installFailed", { command: `${cmd} ${args.join(" ")}`, reason: "go is not on this machine's PATH" });
  if (run.status !== 0) throw new Stop("installFailed", { command: `${cmd} ${args.join(" ")}`, reason: (run.stderr || run.stdout || "").trim().split("\n").slice(-3).join(" ") });
  return `${cmd} ${args.join(" ")}`;
}

/** go build over the module: errors in a file add changed fail verify; others were the project's. */
export function goBuild(root, dir, changed) {
  const run = spawnSync("go", ["build", "./..."], { cwd: dir, encoding: "utf8", timeout: 180_000 });
  if (run.status === 0) return { dir: shown(root, dir), passed: true, command: "go build ./..." };
  const output = `${run.stderr ?? ""}${run.stdout ?? ""}`;
  const ours = changed.some((p) => output.includes(relative(dir, join(root, p)))) || output.includes(GO_MODULE);
  return { dir: shown(root, dir), passed: false, ours, command: "go build ./...", output: output.trim().split("\n").slice(0, 6).join("\n") };
}

const shown = (root, dir) => relative(root, dir) || ".";
