import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Stop } from "./api.mjs";
import { GO_VERSION } from "./version.mjs";

// A Go service: the module pinned with go get, the blank import of its auto package in the file whose
// main starts the server, and each model client that makes its own HTTP client named with the line it
// takes (go/README.md), since Go has no way to watch a client it was not handed.

export const GO_MODULE = "github.com/cortad/cortad/go";
const GO_IMPORT = `_ "${GO_MODULE}/auto"`;
const SERVES = /\b(?:http\.ListenAndServe(?:TLS)?\(|\.ListenAndServe(?:TLS)?\(|\.Run\(|\.Start\(|\.Listen\(|http\.Serve\()/;
const SKIP = /(?:^|\/)(?:vendor|testdata|node_modules|\.[^/]+)(?:\/|$)/;
const MOST_DEPTH = 5;

// Clients that build their own HTTP client, by the import that brings them and the call that makes one.
const CLIENTS = [
  { from: /"github\.com\/openai\/openai-go(?:\/v\d+)?"/, call: /\bopenai\.NewClient\(/g, fix: "option.WithHTTPClient(cortad.Client())" },
  { from: /"github\.com\/anthropics\/anthropic-sdk-go"/, call: /\banthropic\.NewClient\(/g, fix: "option.WithHTTPClient(cortad.Client())" },
  { from: /"github\.com\/sashabaranov\/go-openai"/, call: /\bopenai\.NewClient\(/g, fix: "build it from openai.DefaultConfig(key) with config.HTTPClient = cortad.Client(), through openai.NewClientWithConfig", never: true },
  { from: /"github\.com\/sashabaranov\/go-openai"/, call: /\bopenai\.(?:DefaultConfig|DefaultAzureConfig)\(/g, fix: "config.HTTPClient = cortad.Client() on the config it returns", after: /\.HTTPClient\s*=\s*cortad\.Client\(/ },
  { from: /"google\.golang\.org\/genai"/, call: /\bgenai\.NewClient\(/g, fix: "HTTPClient: cortad.Client() in its ClientConfig" },
  { from: /"github\.com\/tmc\/langchaingo\/llms\/(?:openai|anthropic|googleai|ollama)"/, call: /\b(?:openai|anthropic|googleai|ollama)\.New\(/g, fix: "openai.WithHTTPClient(cortad.Client())" },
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
export function withGoLine(text) {
  if (text.includes(`"${GO_MODULE}/auto"`)) return null;
  const block = /^import\s*\(\s*$/m.exec(text);
  if (block) return `${text.slice(0, block.index + block[0].length)}\n\t${GO_IMPORT}${text.slice(block.index + block[0].length)}`;
  const single = /^import\s+((?:\w+\s+)?"[^"]+")[ \t]*$/m.exec(text);
  if (single) return `${text.slice(0, single.index)}import (\n\t${single[1]}\n\t${GO_IMPORT}\n)${text.slice(single.index + single[0].length)}`;
  const pkg = /^package\s+\w+.*$/m.exec(text);
  return pkg ? `${text.slice(0, pkg.index + pkg[0].length)}\n\nimport ${GO_IMPORT}${text.slice(pkg.index + pkg[0].length)}` : null;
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
