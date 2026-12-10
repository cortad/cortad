import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Stop, readSession } from "./api.mjs";
import { goBuild, goClients, goDetached, goServicesOf } from "./golang.mjs";
import { managerOf } from "./project.mjs";
import { nearest, venvPython } from "./python.mjs";
import { allowed, extOf, listFiles, readText } from "./files.mjs";
import { CLIENTS, EVALS, TESTS, TOOLING, family } from "./rules.mjs";
import { VERSION } from "./version.mjs";
import { bearer, deliver, digester } from "./wire.mjs";

// verify: the Deming lines in this project; where the register line is in, a self-test of capture
// with the project's own client libraries; else the model clients still created without deming.wrap;
// and one sample turn sent through the runtime's own transport, so Cortad marks the app's step done.

const LINES = /\bdeming\.(begin|wrap|otlp|signal|identify|flush|context|run|handler|lambda)\s*\(|cortad\.com\/api\/v1\/(traces|turns)\b|(["']cortad\/register["']|import\s+cortad\.auto|"github\.com\/cortad\/cortad\/go\/auto")|\bcortad\.(Client|Transport|Handler|Identify|Conversation)\s*\(/g;
const SELFTEST_MS = 60_000;
const TYPECHECK_MS = 120_000;
const TYPECHECK_SCRIPTS = ["typecheck", "type-check", "check-types", "types", "tsc"];

export async function verify(root) {
  const session = await readSession(root);
  const { lines, unwrapped } = await deming(root);
  if (!lines.length) throw new Stop("noLines");
  const registered = lines.filter((l) => l.what === "register");
  const tests = [...selfTests(root, registered.filter((l) => /\.[cm]?[jt]sx?$/.test(l.path))), ...pythonSelfTests(root, registered.filter((l) => l.path.endsWith(".py")))];
  const failed = tests.flatMap((t) => (t.error ? [{ dir: t.dir, what: t.error }] : t.libraries.filter((l) => !l.ok).map((l) => ({ dir: t.dir, what: l.name, why: l.why }))));
  if (failed.length) throw new Stop("captureFailed", { failed });
  // Every file add edited: the register line's, each identify line's and each Go client it wired.
  const changed = [...new Set(lines.map((l) => l.path))];
  const typechecks = tests.filter((x) => !x.python).map((x) => typecheck(root, x.at, changed)).filter(Boolean);
  const broken = typechecks.find((c) => c.ours);
  if (broken) throw new Stop("typecheckFailed", broken);
  // Go: the module builds with the line in it, and every model client that makes its own HTTP client has cortad.Client().
  const goModules = goServicesOf(root);
  const builds = goModules.map((dir) => goBuild(root, dir, changed));
  const goBroken = builds.find((b) => !b.passed && b.ours);
  if (goBroken) throw new Stop("goBuildFailed", goBroken);
  const inRoot = (dir) => (c) => ({ ...c, path: join(relative(root, dir) || ".", c.path).replace(/^\.\//, "") });
  const goUnwired = goModules.flatMap((dir) => goClients(dir).filter((c) => !c.ok).map(inRoot(dir)));
  const goUnjoined = goModules.flatMap((dir) => goDetached(dir).map(inRoot(dir)));
  const t = Date.now();
  const capture = tests.map((x) => ({ dir: x.dir, libraries: x.libraries.map((l) => l.name), delivered: x.delivered }));
  // Verify runs before the app has its API key, so the sample's ids are keyed with the setup session.
  const digest = digester(session.session);
  const turn = { id: crypto.randomUUID(), conversation: await digest("conversation", "cortad-verify"), user: await digest("user", "cortad-verify"), start: t, end: t, input: "Sample turn from cortad verify.", output: "Received.", properties: capture.length ? { capture } : undefined, calls: [], tool_calls: [] };
  let res;
  try {
    res = await deliver(`${session.api}/v1/setup/verify`, bearer(session.session), { sdk: `cortad-js/${VERSION}`, lines, turns: [turn] });
  } catch (e) {
    throw new Stop("unreachable", { reason: e?.cause?.code ?? e?.name ?? "network error" });
  }
  if (res.status === 401) throw new Stop("sessionExpired");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Stop("refused", { status: res.status, reason: typeof data.error === "string" ? data.error : res.statusText });
  }
  return { lines, unwrapped: registered.length ? [] : unwrapped, capture, typechecks, builds, goUnwired, goUnjoined };
}

// The service's own typecheck, where it has one: its typecheck script, or tsc on its tsconfig. It fails
// verify only where an error names a file add changed; errors elsewhere were the project's before.
function typecheck(root, dir, changed) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const script = TYPECHECK_SCRIPTS.find((s) => typeof pkg.scripts?.[s] === "string");
  const tsc = [dir, root].map((d) => join(d, "node_modules", ".bin", "tsc")).find(existsSync);
  const [cmd, args] = script ? [managerOf(dir, root), ["run", script]] : tsc && existsSync(join(dir, "tsconfig.json")) ? [tsc, ["--noEmit", "-p", dir]] : [];
  if (!cmd) return null;
  const shown = relative(root, dir) || ".";
  const command = script ? `${cmd} run ${script}` : "tsc --noEmit";
  const start = Date.now();
  const run = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: TYPECHECK_MS, shell: process.platform === "win32" });
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  if (run.error?.code === "ETIMEDOUT" || run.signal) return { dir: shown, command, seconds, slow: true };
  if (run.status === 0) return { dir: shown, command, seconds, passed: true };
  const errors = `${run.stdout}\n${run.stderr}`.split("\n").filter((l) => /error/i.test(l));
  const ours = errors.filter((l) => l.includes("cortad") || changed.some((p) => l.includes(relative(dir, join(root, p)))));
  return { dir: shown, command, seconds, ours: ours.length > 0, lines: (ours.length ? ours : errors).slice(0, 6).join("\n") };
}

// Each service with the register line runs selftest.mjs from its own .cortad folder, so the test
// loads the project's installed cortad and client libraries. The file is removed afterwards.
function selfTests(root, registered) {
  const dirs = new Set(registered.map((l) => serviceDir(root, dirname(join(root, l.path)))).filter(Boolean));
  return [...dirs].map((dir) => {
    const here = join(dir, ".cortad");
    mkdirSync(here, { recursive: true, mode: 0o700 });
    if (!existsSync(join(here, ".gitignore"))) writeFileSync(join(here, ".gitignore"), "*\n");
    const script = join(here, "selftest.mjs");
    copyFileSync(new URL("./selftest.mjs", import.meta.url), script);
    const shown = dir === root ? "." : dir.slice(root.length + 1);
    try {
      const out = execFileSync(process.execPath, [script], { cwd: dir, encoding: "utf8", timeout: SELFTEST_MS, env: { ...process.env, NODE_OPTIONS: "" } });
      const result = JSON.parse(out.trim().split("\n").at(-1));
      if (!result.register) return { dir: shown, at: dir, libraries: [], error: "cortad is not installed here" };
      return { dir: shown, at: dir, ...result };
    } catch (e) {
      return { dir: shown, at: dir, libraries: [], error: (e.stderr || e.message || "").trim().split("\n").slice(-2).join(" ") };
    } finally {
      rmSync(script, { force: true });
    }
  });
}

// Each Python service with `import cortad.auto` runs the self-test its installed cortad ships, with its
// own interpreter, so it tests the client libraries it has.
function pythonSelfTests(root, registered) {
  const dirs = new Set(registered.map((l) => nearest(root, dirname(join(root, l.path)))).filter(Boolean));
  return [...dirs].map((dir) => {
    const shown = relative(root, dir) || ".";
    try {
      const out = execFileSync(venvPython(dir) ?? "python3", ["-m", "cortad.selftest"], { cwd: dir, encoding: "utf8", timeout: SELFTEST_MS });
      return { dir: shown, at: dir, python: true, ...JSON.parse(out.trim().split("\n").at(-1)) };
    } catch (e) {
      return { dir: shown, at: dir, python: true, libraries: [], error: (e.stderr || e.message || "").trim().split("\n").slice(-2).join(" ") };
    }
  });
}

function serviceDir(root, from) {
  for (let dir = from; dir.length >= root.length; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dir === root) break;
  }
  return null;
}

// How far back from a client's construction the call around it is looked for.
const WRAP_REACH = 300;
const WRAP = /deming\.wrap\s*$/;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Whether the client made at `at` is wrapped: inside a deming.wrap( call still open around it, or
// assigned to a name this file hands to deming.wrap.
function wrapped(text, at) {
  for (let i = at - 1, depth = 0; i >= Math.max(0, at - WRAP_REACH); i--) {
    if (text[i] === ")") depth++;
    else if (text[i] === "(" && depth-- === 0) {
      if (WRAP.test(text.slice(Math.max(0, i - 20), i))) return true;
      depth = 0;
    }
  }
  const name = /([\w$.]+)\s*=\s*(?:new\s+)?(?:[\w$]+\.)?$/.exec(text.slice(Math.max(0, at - 120), at))?.[1];
  return Boolean(name && new RegExp(`deming\\.wrap\\(\\s*${escape(name)}\\s*[),]`).test(text));
}

async function deming(root) {
  const lines = [];
  const unwrapped = [];
  const lineAt = (text, index) => text.slice(0, index).split("\n").length;
  for (const path of await listFiles(root)) {
    const fam = family(extOf(path));
    if (!allowed(path) || !fam || fam.name === "text" || fam.name === "data") continue;
    const text = await readText(root, path).catch(() => null);
    if (!text) continue;
    for (const m of text.matchAll(LINES)) lines.push({ path, line: lineAt(text, m.index), what: m[1] ? `deming.${m[1]}` : m[2] ? `/v1/${m[2]}` : m[4] ? `cortad.${m[4]}` : "register" });
    // Tests and the root's tooling make clients the app never answers with.
    if ((TESTS.test(path) || TOOLING.test(path)) && !EVALS.test(path)) continue;
    for (const m of text.matchAll(CLIENTS)) {
      const what = m[1] ?? m[2];
      const at = m.index + m[0].lastIndexOf(what);
      if (!wrapped(text, at)) unwrapped.push({ path, line: lineAt(text, at), what: m[2] ? `genai.${what}` : what });
    }
  }
  return { lines, unwrapped };
}
