import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

// Where an app reads its signed-in user from a sign-in library, the line that names them to Deming goes
// straight after, so each turn is that person's: Auth.js and NextAuth's session, Better Auth's, Clerk's
// auth() and currentUser(), Supabase's getUser(). A user the app's framework leaves on the request
// (Passport's req.user, express-jwt's req.auth) is read with no line at all.

const READS = [
  { re: /^([ \t]*)(?:const|let)\s+(\w+)\s*=\s*await\s+(?:auth|getServerSession|auth\.api\.getSession)\(.*\);?[ \t]*$/gm, id: (m) => `${m[2]}?.user?.id ?? ${m[2]}?.user?.email` },
  { re: /^([ \t]*)(?:const|let)\s+\{[^}]*\buserId\b[^}]*\}\s*=\s*(?:await\s+)?auth\(\);?[ \t]*$/gm, id: () => "userId" },
  { re: /^([ \t]*)(?:const|let)\s+(\w+)\s*=\s*await\s+currentUser\(\);?[ \t]*$/gm, id: (m) => `${m[2]}?.id` },
  { re: /^([ \t]*)(?:const|let)\s+\{\s*data\s*:\s*\{\s*user\s*\}\s*(?:,[^}]*)?\}\s*=\s*await\s+[\w.]+\.auth\.getUser\(.*\);?[ \t]*$/gm, id: () => "user?.id" },
];
const IMPORT = 'import { deming } from "cortad";';
const IMPORTS = /^import\b[\s\S]*?['"][^'"\n]+['"];?[ \t]*$/gm;
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "test", "tests", "__tests__"]);
const DEEPEST = 6;

/** The file with deming.identify after each sign-in read, or null when there is none to add. */
export function withIdentify(text) {
  if (text.includes("deming.identify(") || /^\s*["']use client["']/.test(text) || !/^import\b/m.test(text)) return null;
  const found = READS.flatMap(({ re, id }) => [...text.matchAll(re)].map((m) => ({ end: m.index + m[0].length, line: `${m[1]}deming.identify(${id(m)});` })));
  if (!found.length) return null;
  for (const f of found.sort((a, b) => b.end - a.end)) text = `${text.slice(0, f.end)}\n${f.line}${text.slice(f.end)}`;
  if (!/import\s*\{[^}]*\bdeming\b[^}]*\}\s*from\s*["']cortad["']/.test(text)) {
    const last = [...text.matchAll(IMPORTS)].at(-1);
    const at = last.index + last[0].length;
    text = `${text.slice(0, at)}\n${IMPORT}${text.slice(at)}`;
  }
  return text;
}

// The lines withIdentify puts in, and its import once nothing else in the file uses deming.
const PLACED = /^[ \t]*deming\.identify\((?:(\w+)\?\.user\?\.id \?\? \1\?\.user\?\.email|userId|\w+\?\.id)\);\n/gm;

/** The file without the lines add put in for the person, or null when it has none. */
export function withoutIdentify(text) {
  const out = text.replace(PLACED, "");
  if (out === text) return null;
  return /\bdeming\./.test(out) ? out : out.replace(`${IMPORT}\n`, "");
}

/** Each source file of a service given the identify line, with the lines it gained. */
export function identifyIn(dir) {
  const done = [];
  for (const path of sources(dir)) {
    const before = readFileSync(join(dir, path), "utf8");
    const after = withIdentify(before);
    if (after === null) continue;
    writeFileSync(join(dir, path), after);
    const had = new Set(before.split("\n"));
    done.push(...after.split("\n").filter((l) => l.includes("deming.identify(") && !had.has(l)).map((l) => `${path}: ${l.trim()}`));
  }
  return done;
}

function sources(dir, depth = 0, base = dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => {
    if (e.name.startsWith(".") || SKIP.has(e.name)) return [];
    const path = join(dir, e.name);
    if (e.isDirectory()) return depth < DEEPEST ? sources(path, depth + 1, base) : [];
    return SOURCE.test(e.name) && !/\.(?:test|spec)\./.test(e.name) && !e.name.endsWith(".d.ts") ? [relative(base, path)] : [];
  });
}
