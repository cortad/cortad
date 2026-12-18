import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIR, readSession } from "./api.mjs";
import { allowed, listFiles } from "./files.mjs";
import { withoutIdentify } from "./identify.mjs";
import { managerOf, revealedOnly, servicesOf, shown, uninstallCommand, withoutLine } from "./project.mjs";
import { pythonGroupOf, pythonManagerOf, pythonServicesOf, pythonUninstall, venvPython } from "./python.mjs";

// remove: everything add and describe left here, undone. The line comes out of each file, the package
// comes out where nothing else uses it, the key leaves .env.example, the preview Cortad holds is
// deleted, and .cortad goes. Lines the app wrote itself (deming.begin and the like) are named, not
// touched.

const OTHER = /\bdeming\.\w+\s*\(|from\s+["']cortad["']|require\(\s*["']cortad["']\s*\)|from\s+cortad\s+import/;
const ENV_BLOCK = /\n*# Cortad Deming: copy the key from Cortad\. Unset, nothing is captured or sent\.\nCORTAD_API_KEY=[^\n]*\n?/;

export async function remove(root) {
  const done = { edited: [], kept: [], uninstalled: [], env: [] };
  const session = await readSession(root).catch(() => null);
  for (const path of await listFiles(root)) {
    if (!allowed(path) && !/instrumentation\.[cm]?[jt]s$/.test(path)) continue;
    const file = join(root, path);
    let text;
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    const unnamed = withoutIdentify(text);
    if (unnamed !== null) {
      writeFileSync(file, unnamed);
      done.edited.push(path);
      text = unnamed;
    }
    if (text.includes("cortad/register") || /import\s+cortad\.auto/.test(text)) {
      const out = withoutLine(text);
      if (out.empty || revealedOnly(root, path, out.text)) rmSync(file); else writeFileSync(file, out.text);
      done.edited.push(path);
      text = out.text;
    }
    if (OTHER.test(text)) done.kept.push(path);
  }
  for (const dir of servicesOf(root)) {
    if (done.kept.some((p) => join(root, p).startsWith(dir))) continue;
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (!({ ...pkg.dependencies, ...pkg.devDependencies }).cortad) continue;
    const [cmd, args] = uninstallCommand(managerOf(dir, root));
    if (spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 300_000, shell: process.platform === "win32" }).status === 0) done.uninstalled.push(shown(root, dir));
  }
  for (const dir of pythonServicesOf(root)) {
    if (done.kept.some((p) => join(root, p).startsWith(dir))) continue;
    if (uninstallPython(dir)) done.uninstalled.push(shown(root, dir));
  }
  for (const example of new Set(servicesOf(root).concat(pythonServicesOf(root), root).flatMap((d) => [".env.example", ".env.local.example", ".env.sample", ".env.template", "example.env", ".env.dist"].map((n) => join(d, n))))) {
    if (!existsSync(example)) continue;
    const text = readFileSync(example, "utf8");
    if (ENV_BLOCK.test(text)) { writeFileSync(example, text.replace(ENV_BLOCK, "\n")); done.env.push(shown(root, example)); }
  }
  if (session) done.deleted = await deletePreview(session);
  rmSync(join(root, DIR), { recursive: true, force: true });
  return done;
}

// The package out of a Python service, the way it went in: its manager, or its requirements and
// virtual environment.
function uninstallPython(dir) {
  const manager = pythonManagerOf(dir);
  const command = pythonUninstall(manager, pythonGroupOf(dir));
  if (command) return spawnSync(command[0], command[1], { cwd: dir, encoding: "utf8", timeout: 300_000 }).status === 0;
  const requirements = join(dir, "requirements.txt");
  let removed = false;
  if (existsSync(requirements)) {
    const text = readFileSync(requirements, "utf8");
    const out = text.split("\n").filter((l) => !/^cortad\b/.test(l.trim())).join("\n");
    if (out !== text) { writeFileSync(requirements, out); removed = true; }
  }
  const python = venvPython(dir);
  if (python && spawnSync(python, ["-m", "pip", "uninstall", "-y", "cortad"], { cwd: dir, encoding: "utf8", timeout: 300_000 }).status === 0) removed = true;
  return removed;
}

async function deletePreview(session) {
  try {
    const res = await fetch(`${session.api}/v1/setup/preview`, { method: "DELETE", headers: { authorization: `Bearer ${session.session}` }, signal: AbortSignal.timeout(30_000) });
    return res.ok && ((await res.json())?.deleted ?? 0) > 0;
  } catch {
    return false;
  }
}
