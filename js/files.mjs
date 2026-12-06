import { execFileSync } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { LIMITS, SKIP_DIRS, SKIP_NAMES } from "./rules.mjs";

const decoder = new TextDecoder("utf-8", { fatal: true });
const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// The files git tracks or would track under root, in git's order; a walk of the folder outside git.
export async function listFiles(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"],
    });
    return [...new Set(out.split("\0").filter(Boolean))];
  } catch {
    return walk(root, "");
  }
}

async function walk(root, dir) {
  const names = (await readdir(join(root, dir)).catch(() => [])).sort(byBytes);
  const found = [];
  for (const name of names) {
    if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
    const path = dir ? `${dir}/${name}` : name;
    const st = await lstat(join(root, path)).catch(() => null);
    if (st?.isDirectory()) found.push(...(await walk(root, path)));
    else if (st?.isFile()) found.push(path);
  }
  return found;
}

// Whether a path is one describe may open: never a dot file or folder, a vendored or built folder,
// a lockfile, a key or a minified bundle.
export function allowed(path) {
  const parts = path.split("/");
  if (parts.some((p) => p.startsWith("."))) return false;
  if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) return false;
  return !SKIP_NAMES.test(parts.at(-1));
}

export const extOf = (path) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

// A file's text, or null for a link, a binary, invalid UTF-8, a file over the size limit or a
// minified one. Windows line endings read as \n so lines count the same everywhere.
export async function readText(root, path) {
  const full = join(root, path);
  const st = await lstat(full).catch(() => null);
  if (!st?.isFile() || st.size > LIMITS.fileBytes) return null;
  const bytes = await readFile(full).catch(() => null);
  if (!bytes || bytes.subarray(0, 8192).includes(0)) return null;
  let text;
  try { text = decoder.decode(bytes); } catch { return null; }
  text = text.replaceAll("\r\n", "\n");
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines++;
  if (bytes.length > 20000 && lines * 1000 < bytes.length) return null;
  return text;
}
