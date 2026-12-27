import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

// The Python side of add, verify and remove: each Python service that calls a model, how it installs
// packages, the files its server starts from, and the one line that turns Deming on there.

// isort: skip keeps it first through isort and Ruff, which would sort it among the app's imports.
export const PY_LINE = "import cortad.auto  # noqa: F401  # isort: skip";
export const PY_REGISTER = /^\s*import\s+cortad\.auto\b/m;
const MANIFESTS = ["pyproject.toml", "requirements.txt", "setup.py", "Pipfile"];
const APPS = /^\s*\w+\s*(?::\s*\w+\s*)?=\s*(?:fastapi\.)?(?:FastAPI|Starlette|Flask|Quart|Litestar|Sanic)\s*\(/m;
const DEEPEST = 3;

const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };

export function pythonServicesOf(root) {
  let preview = null;
  try { preview = JSON.parse(read(join(root, ".cortad", "deming.json"))); } catch {}
  const calls = (preview?.entries ?? []).filter((e) => e.kinds?.includes("model") && /\.py$/.test(e.path ?? "")).map((e) => e.path);
  return [...new Set(calls.map((p) => nearest(root, dirname(join(root, p)))).filter(Boolean))];
}

export function nearest(root, from) {
  for (let dir = from; dir.startsWith(root); dir = dirname(dir)) {
    if (MANIFESTS.some((m) => existsSync(join(dir, m)))) return dir;
    if (dir === root) break;
  }
  return null;
}

// uv, poetry and pipenv by their lock files; pip with requirements.txt otherwise.
export function pythonManagerOf(dir) {
  if (existsSync(join(dir, "uv.lock"))) return "uv";
  if (existsSync(join(dir, "poetry.lock")) || /^\[tool\.poetry\]/m.test(read(join(dir, "pyproject.toml")))) return "poetry";
  if (existsSync(join(dir, "Pipfile"))) return "pipenv";
  return "pip";
}

export function pythonInstall(manager, spec, group) {
  const g = group ? ["--group", group] : [];
  return { uv: ["uv", ["add", ...g, spec]], poetry: ["poetry", ["add", ...g, spec]], pipenv: ["pipenv", ["install", ...(group ? ["--dev"] : []), spec]] }[manager] ?? null;
}

export function pythonUninstall(manager, group) {
  const g = group ? ["--group", group] : [];
  return { uv: ["uv", ["remove", ...g, "cortad"]], poetry: ["poetry", ["remove", ...g, "cortad"]], pipenv: ["pipenv", ["uninstall", "cortad"]] }[manager] ?? null;
}

// A library's example app (its server under example/, demo/ or sample/ beside the library's own
// manifest) takes the package in that folder's dependency group, never in what the library ships with.
const EXAMPLE = /^(?:examples?|demos?|samples?)$/;
export function exampleGroup(entries) {
  const tops = new Set(entries.map((e) => (e.path.includes("/") ? e.path.split("/")[0] : "")));
  const [top] = tops;
  return tops.size === 1 && EXAMPLE.test(top) ? top : undefined;
}

// The dependency group cortad sits in, read back from pyproject.toml, so remove takes it from there.
export function pythonGroupOf(dir) {
  const text = read(join(dir, "pyproject.toml"));
  const poetry = /^\[tool\.poetry\.group\.([\w-]+)\.dependencies\]\n(?:(?!\[)[^\n]*\n)*?cortad\s*=/m.exec(text);
  if (poetry) return poetry[1];
  const groups = /^\[dependency-groups\]\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? "";
  return /^([\w-]+)\s*=\s*\[[^\]]*["']cortad(?![\w-])/m.exec(groups)?.[1];
}

// The interpreter of the service's own virtual environment, where there is one.
export function venvPython(dir) {
  for (const env of [".venv", "venv", "env"]) for (const bin of ["bin/python", "Scripts/python.exe"]) if (existsSync(join(dir, env, bin))) return join(dir, env, bin);
  return null;
}

// The files a Python server starts from: Django's wsgi.py and asgi.py, else the module that builds the
// app (FastAPI, Starlette, Flask and their kin), else the usual names.
export function pythonEntriesOf(dir) {
  if (existsSync(join(dir, "manage.py"))) {
    const found = files(dir).filter((p) => /(?:^|\/)(?:wsgi|asgi)\.py$/.test(p));
    if (found.length) return found.map((p) => ({ path: p, how: "Django's wsgi.py and asgi.py" }));
  }
  const app = files(dir).find((p) => APPS.test(read(join(dir, p))));
  if (app) return [{ path: app, how: "the module that builds the app" }];
  const usual = ["main.py", "app.py", "server.py", "app/main.py", "src/main.py"].find((p) => existsSync(join(dir, p)));
  return usual ? [{ path: usual, how: "the usual file name" }] : [];
}

function files(dir, depth = 0, base = dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => {
    if (e.name.startsWith(".") || ["node_modules", "venv", "env", "__pycache__", "site-packages", "tests", "test"].includes(e.name)) return [];
    const path = join(dir, e.name);
    if (e.isDirectory()) return depth < DEEPEST ? files(path, depth + 1, base) : [];
    return e.name.endsWith(".py") ? [relative(base, path)] : [];
  }).sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
}

// The line goes after the module's docstring and any __future__ import, which must stay first.
export function withPythonLine(text) {
  if (PY_REGISTER.test(text)) return null;
  const lines = text.split("\n");
  let at = 0;
  if (/^\s*#!/.test(lines[0] ?? "")) at = 1;
  while (at < lines.length && /^\s*#.*coding[:=]/.test(lines[at])) at++;
  const doc = /^\s*[rRuU]?("""|''')/.exec(lines[at] ?? "");
  if (doc) {
    const quote = doc[1];
    const rest = lines[at].slice(lines[at].indexOf(quote) + 3);
    if (rest.includes(quote)) at++;
    else { at++; while (at < lines.length && !lines[at].includes(quote)) at++; at++; }
  }
  for (let i = at; i < lines.length; i++) if (/^\s*from\s+__future__\s+import\b/.test(lines[i])) at = i + 1;
  lines.splice(at, 0, PY_LINE);
  return lines.join("\n");
}

export const withoutPythonLine = (text) => text.split("\n").filter((l) => !/^\s*import\s+cortad\.auto\b.*$/.test(l)).join("\n");
