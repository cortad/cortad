import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

// The parts of a project the setup commands touch: each service that calls a model, its package
// manager, the file its server starts from, and the one line that turns Deming on there.

export const REGISTER = /["']cortad\/register["']|^\s*import\s+cortad\.auto\b/m;
const NEXT_LINE = 'if (process.env.NEXT_RUNTIME === "nodejs") await import("cortad/register");';
// An app with routes on the edge runtime loads it in both runtimes: on the edge, fetch is what it sees.
const NEXT_BOTH = 'await import("cortad/register");';
const EDGE_ROUTE = /export\s+const\s+runtime\s*=\s*["']edge["']/;
const SERVERS = ["next", "express", "fastify", "hono", "@nestjs/core", "koa", "@remix-run/node", "@react-router/node", "nuxt", "@sveltejs/kit", "astro", "elysia", "@hapi/hapi", "restify", "@trpc/server"];
const SCRIPTS = ["start", "start:prod", "serve", "dev", "server"];
// Frameworks whose server is their own command load a file of the app's when that server starts: the
// line goes there, in a file written when the project has none (with what the framework needs of it).
// Nitro, under Nuxt, drops an import nothing uses, so its plugin uses what the line exports.
const HOOKS = [
  { dep: "@sveltejs/kit", how: "SvelteKit's server hooks", base: "src/hooks.server", body: "" },
  { dep: "nuxt", how: "a Nuxt server plugin", base: "server/plugins/cortad", line: 'import { watching } from "cortad/register";', body: "\n// Nitro leaves out an import nothing uses.\nexport default () => watching;\n" },
  { dep: "astro", how: "Astro's middleware", base: "src/middleware", body: "\nexport const onRequest = (_context, next) => next();\n" },
];
const HOOK_BODIES = new Set(HOOKS.map((h) => h.body.trim()));
// React Router and Remix keep their server entry inside the framework until the app reveals it; add
// reveals it (the file `react-router reveal` writes) to put the line at its top. Only for an app that
// runs on Node and has what that file imports: anything else names its own entry.
const REVEALED = {
  "@react-router/dev": { how: "React Router's server entry", needs: ["@react-router/node", "isbot", "react-dom"] },
  "@remix-run/dev": { how: "Remix's server entry", needs: ["@remix-run/node", "isbot", "react-dom"] },
};
const CONVENTIONS = ["src/main.ts", "src/server.ts", "src/index.ts", "src/app.ts", "server.ts", "index.ts", "app.ts", "main.ts", "src/server.js", "src/index.js", "src/app.js", "server.js", "index.js", "app.js", "main.js", "server.mjs", "index.mjs", "app.mjs", "server/index.ts", "server/index.js", "src/server/index.ts", "src/server/index.js"];

// A browser app (a bundler and a UI library, no server) names models and API paths without calling a
// model from a server, so it is never a service to add Deming to.
const BUNDLERS = ["vite", "webpack", "react-scripts", "parcel", "@vitejs/plugin-react", "@angular/cli", "@sveltejs/vite-plugin-svelte"];
const browserOnly = (pkg) => BUNDLERS.some((d) => d in depsOf(pkg)) && !SERVERS.some((d) => d in depsOf(pkg));

const readJson = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };
const depsOf = (pkg) => ({ ...pkg?.dependencies, ...pkg?.devDependencies });

// Each server that runs the app's AI. A model call found in a workspace library belongs to the servers
// that depend on it, and one line in a server covers every package it loads, so libraries and browser
// apps are never services of their own. The root, when describe has not run.
export function servicesOf(root) {
  const preview = readJson(join(root, ".cortad", "deming.json"));
  const all = (preview?.entries ?? []).filter((e) => e.kinds?.includes("model"));
  const calls = all.filter((e) => /\.[cm]?[jt]sx?$/.test(e.path ?? "")).map((e) => e.path);
  const near = [...new Set(calls.map((p) => nearestPackage(root, dirname(join(root, p)))).filter(Boolean))].filter((d) => !browserOnly(readJson(join(d, "package.json"))));
  if (!near.length) return !all.length && existsSync(join(root, "package.json")) ? [root] : [];
  const workspace = packagesOf(root);
  const used = new Set(workspace.flatMap((w) => Object.keys(depsOf(w.pkg))));
  const library = (dir) => used.has(readJson(join(dir, "package.json"))?.name);
  const services = new Set();
  for (const dir of near) {
    if (!library(dir) && isServer(dir, root)) { services.add(dir); continue; }
    const name = readJson(join(dir, "package.json"))?.name;
    for (const w of workspace) if (name && name in depsOf(w.pkg) && !library(w.dir) && isServer(w.dir, root)) services.add(w.dir);
  }
  if (!services.size) for (const dir of near) if (isServer(dir, root)) services.add(dir);
  return services.size ? [...services] : near;
}

function nearestPackage(root, from) {
  for (let dir = from; dir.startsWith(root); dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dir === root) break;
  }
  return null;
}

const isServer = (dir, root) => {
  const pkg = readJson(join(dir, "package.json")) ?? {};
  return SERVERS.some((d) => d in depsOf(pkg)) || Boolean(entryOf(dir, root)?.how.includes("script"));
};

// The workspace's packages, from package.json workspaces or pnpm-workspace.yaml: plain paths and
// one-level globs (packages/*), which is how nearly every workspace lists them.
function packagesOf(root) {
  const declared = readJson(join(root, "package.json"))?.workspaces;
  let globs = Array.isArray(declared) ? declared : declared?.packages ?? [];
  if (existsSync(join(root, "pnpm-workspace.yaml"))) globs = globs.concat([...readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").matchAll(/^\s*-\s*["']?([^"'\n#]+?)["']?\s*$/gm)].map((m) => m[1]));
  const dirs = globs.flatMap((g) => {
    if (!g.endsWith("/*")) return [join(root, g)];
    const base = join(root, g.slice(0, -2));
    try { return readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(base, e.name)); } catch { return []; }
  });
  return dirs.flatMap((dir) => { const pkg = readJson(join(dir, "package.json")); return pkg ? [{ dir, pkg }] : []; });
}

// The package manager the project says it uses (packageManager), else the one its lockfile is for.
// Where several lockfiles sit side by side, npm's wins over bun's, which is often a leftover.
export function managerOf(dir, root) {
  for (let d = dir; d.startsWith(root); d = dirname(d)) {
    const declared = /^(npm|pnpm|yarn|bun)@/.exec(readJson(join(d, "package.json"))?.packageManager ?? "")?.[1];
    if (declared) return declared;
    if (existsSync(join(d, "pnpm-lock.yaml"))) return "pnpm";
    if (existsSync(join(d, "yarn.lock"))) return "yarn";
    if (existsSync(join(d, "package-lock.json"))) return "npm";
    if (existsSync(join(d, "bun.lockb")) || existsSync(join(d, "bun.lock"))) return "bun";
    if (d === root) break;
  }
  return "npm";
}

export function installCommand(manager, spec) {
  return {
    npm: ["npm", ["install", "--save-exact", "--no-audit", "--no-fund", spec]],
    pnpm: ["pnpm", ["add", "--save-exact", spec]],
    yarn: ["yarn", ["add", "--exact", spec]],
    bun: ["bun", ["add", "--exact", spec]],
  }[manager];
}

export const uninstallCommand = (manager) => ({ npm: ["npm", ["uninstall", "--no-audit", "--no-fund", "cortad"]], pnpm: ["pnpm", ["remove", "cortad"]], yarn: ["yarn", ["remove", "cortad"]], bun: ["bun", ["remove", "cortad"]] })[manager];

// The file the service's server starts from, and how it was found. A Next.js app has no such file; it
// takes the line in instrumentation.ts, which Next runs once when its server starts.
export function entryOf(dir, root = dir) {
  const pkg = readJson(join(dir, "package.json")) ?? {};
  const deps = depsOf(pkg);
  if (deps.next) {
    const src = existsSync(join(dir, "src", "app")) || existsSync(join(dir, "src", "pages"));
    const ts = existsSync(join(dir, "tsconfig.json"));
    const found = ["ts", "js", "mjs"].map((x) => join(src ? "src" : "", `instrumentation.${x}`)).find((p) => existsSync(join(dir, p)));
    return { path: found ?? join(src ? "src" : "", `instrumentation.${ts ? "ts" : "js"}`), how: "Next.js's instrumentation hook", next: true, major: Number(String(deps.next).match(/\d+/)?.[0] ?? 0), edge: hasEdgeRoutes(join(dir, src ? "src" : "")) };
  }
  if (deps["@nestjs/core"] && existsSync(join(dir, "src", "main.ts"))) return { path: "src/main.ts", how: "NestJS's src/main.ts" };
  const framework = Object.keys(REVEALED).find((f) => deps[f]);
  if (framework) {
    const { how, needs } = REVEALED[framework];
    const found = ["tsx", "jsx", "ts", "js"].map((x) => `app/entry.server.${x}`).find((p) => existsSync(join(dir, p)));
    if (found) return { path: found, how };
    if (!needs.every((d) => deps[d])) return null;
    const ext = existsSync(join(dir, "tsconfig.json")) ? "tsx" : "jsx";
    const body = defaultEntry(dir, root, framework, ext);
    return body ? { path: `app/entry.server.${ext}`, how, body } : null;
  }
  const hook = HOOKS.find((h) => deps[h.dep]);
  if (hook) {
    const found = ["ts", "js", "mjs"].map((x) => `${hook.base}.${x}`).find((p) => existsSync(join(dir, p)));
    return { path: found ?? `${hook.base}.${existsSync(join(dir, "tsconfig.json")) ? "ts" : "js"}`, how: hook.how, body: hook.body, line: hook.line };
  }
  for (const s of SCRIPTS) {
    const file = fileIn(pkg.scripts?.[s], dir);
    if (file) return { path: file, how: `the ${s} script` };
  }
  // A workspace whose server the monorepo's root starts: a root script naming a file in it.
  if (root !== dir) {
    const scripts = Object.entries(readJson(join(root, "package.json"))?.scripts ?? {});
    const inside = relative(root, dir);
    for (const [name, script] of scripts) {
      const file = fileIn(script, root);
      if (file?.startsWith(`${inside}/`)) return { path: file.slice(inside.length + 1), how: `the root's ${name} script` };
    }
  }
  const main = source(pkg.main, dir);
  if (main) return { path: main, how: "package.json's main" };
  const known = CONVENTIONS.find((p) => existsSync(join(dir, p)));
  return known ? { path: known, how: "the usual file name" } : null;
}

function defaultEntry(dir, root, framework, ext) {
  for (const at of new Set([dir, root])) {
    const file = join(at, "node_modules", framework, "dist", "config", "defaults", `entry.server.node.${ext}`);
    if (existsSync(file)) return readFileSync(file, "utf8");
  }
  return null;
}

// Whether a server entry is the framework's own, unchanged since add revealed it.
export function revealedOnly(root, path, text) {
  const m = /(?:^|\/)app\/entry\.server\.(tsx|jsx)$/.exec(path);
  if (!m) return false;
  const dir = join(root, path.slice(0, m.index));
  const same = (a) => a.replace(/\n{3,}/g, "\n\n").trim();
  return Object.keys(REVEALED).some((f) => { const d = defaultEntry(dir, root, f, m[1]); return d !== null && same(d) === same(text); });
}

function hasEdgeRoutes(base) {
  for (const top of ["app", "pages"]) {
    const stack = [join(base, top)];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const path = join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== "node_modules") stack.push(path); }
        else if (/\.[cm]?[jt]sx?$/.test(e.name) && EDGE_ROUTE.test(readFileSync(path, "utf8"))) return true;
      }
    }
  }
  return false;
}

// The source file a script runs, where a built file (dist/, build/) is read back to its source.
function fileIn(script, dir) {
  if (typeof script !== "string") return null;
  for (const token of script.split(/[\s=;&|]+/)) if (/\.(?:[cm]?[jt]sx?)$/.test(token)) { const f = source(token, dir); if (f) return f; }
  return null;
}

function source(file, dir) {
  if (typeof file !== "string" || !file) return null;
  const clean = file.replace(/^\.\//, "");
  if (existsSync(join(dir, clean)) && !/^(?:dist|build|out|lib)\//.test(clean)) return clean;
  const base = clean.replace(/^(?:dist|build|out|lib)\//, "src/").replace(/\.[cm]?js$/, "");
  return [".ts", ".mts", ".js", ".mjs", ".cts", ".cjs"].map((x) => base + x).find((p) => existsSync(join(dir, p))) ?? (existsSync(join(dir, clean)) ? clean : null);
}

// The text with the line added as the file's first statement, or null when it is there already.
export function withLine(text, path, pkg, next = false, edge = false) {
  if (REGISTER.test(text)) return null;
  if (next) return withNext(text, edge ? NEXT_BOTH : NEXT_LINE);
  const commonjs = /\.c[jt]s$/.test(path) || (/\.js$/.test(path) && pkg?.type !== "module" && !/^\s*import\s/m.test(text) && /\brequire\s*\(/.test(text));
  // In the file's own style: its quotes, and a semicolon only where its statements end with one.
  const sample = /^\s*(?:import\s[^\n]*|(?:const|let|var)\s[^\n]*require\([^\n]*)$/m.exec(text)?.[0] ?? "";
  const q = /'/.test(sample) && !/"/.test(sample) ? "'" : '"';
  const end = sample && !/;\s*$/.test(sample) ? "" : ";";
  const line = commonjs ? `require(${q}cortad/register${q})${end}` : `import ${q}cortad/register${q}${end}`;
  const lines = text.split("\n");
  let at = 0;
  while (at < lines.length && (/^#!/.test(lines[at]) || /^\s*["']use (?:strict|client|server)["'];?\s*$/.test(lines[at]))) at++;
  lines.splice(at, 0, line);
  return lines.join("\n");
}

function withNext(text, line) {
  if (!text.trim()) return `export async function register() {\n  ${line}\n}\n`;
  const fn = /export\s+(async\s+)?function\s+register\s*\([^)]*\)\s*\{/.exec(text);
  if (!fn) return `${text.replace(/\s*$/, "")}\n\nexport async function register() {\n  ${line}\n}\n`;
  const head = fn[1] ? fn[0] : fn[0].replace(/function/, "async function");
  return `${text.slice(0, fn.index)}${head}\n  ${line}${text.slice(fn.index + fn[0].length)}`;
}

// The text without what add put in: the register line, and a Lambda handler's wrapping (its import,
// its reassignment, and the let its const became). Whether anything of the file is left to keep.
export function withoutLine(text) {
  const wrapped = [...text.matchAll(/^(\w+) = deming\.lambda\(\1\);$/gm)].map((m) => m[1]);
  let out = text.split("\n").filter((l) => !/^\s*(?:import\s+["']cortad\/register["'];?|require\(["']cortad\/register["']\);?|(?:if \(process\.env\.NEXT_RUNTIME === "nodejs"\) )?await import\("cortad\/register"\);|import\s+\{\s*watching\s*\}\s+from\s+["']cortad\/register["'];?|import\s+cortad\.auto\b.*|import \{ deming \} from "cortad";|const \{ deming \} = require\("cortad"\);|(\w+) = deming\.lambda\(\1\);|module\.exports\.(\w+) = deming\.lambda\(module\.exports\.\2\);)\s*$/.test(l)).join("\n");
  for (const name of wrapped) out = out.replace(new RegExp(`^export let ${name}\\b`, "m"), `export const ${name}`);
  if (wrapped.length || /deming\.lambda\(module\.exports/.test(text)) out = out.replace(/\n+$/, "\n");
  out = out.replace(/\n{3,}/g, "\n\n");
  const empty = /^\s*export\s+async\s+function\s+register\s*\(\s*\)\s*\{\s*\}\s*$/.test(out) || HOOK_BODIES.has(out.trim());
  return { text: out, empty };
}

export const shown = (root, path) => relative(root, path) || ".";
