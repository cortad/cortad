import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

// Where an app reads its signed-in user from a sign-in library, the line that names them to Deming goes
// straight after, so each turn is that person's: Auth.js's auth(), NextAuth v4's getServerSession,
// Better Auth's getSession, Clerk's auth() and currentUser(), Supabase's getUser(). A user the app's
// framework leaves on the request (Passport's req.user, express-jwt's req.auth) is read with no line.
// Each read is matched by the module its call is imported from, and names the person with fields that
// library's own types have, so the line typechecks wherever the read does.

// A module of the app's own, as Auth.js's auth() and Better Auth's instance are: ./auth, @/auth, ~/lib/auth.
const LOCAL = /^(?:\.{1,2}|[@~#])\//;
const NEXT_AUTH = /^next-auth(?:\/next)?$/;
const CLERK = /^@clerk\//;
const assigned = (call) => new RegExp(`^([ \\t]*)(?:const|let)\\s+(\\w+)\\s*=\\s*await\\s+${call}\\(.*\\);?[ \\t]*$`, "gm");

const READS = [
  { call: "auth", from: LOCAL, re: assigned("auth"), id: (v) => `${v}?.user?.id ?? ${v}?.user?.email` },
  // NextAuth v4's default session user has a name, an email and an image, and no id.
  { call: "getServerSession", from: NEXT_AUTH, re: assigned("getServerSession"), id: (v) => `${v}?.user?.email` },
  { call: "auth", from: LOCAL, re: assigned("auth\\.api\\.getSession"), id: (v) => `${v}?.user?.id` },
  { call: "auth", from: CLERK, re: assigned("auth"), id: (v) => `${v}.userId` },
  { call: "auth", from: CLERK, re: /^([ \t]*)(?:const|let)\s+\{[^}]*\buserId\b[^}]*\}\s*=\s*(?:await\s+)?auth\(\);?[ \t]*$/gm, id: () => "userId" },
  { call: "currentUser", from: CLERK, re: assigned("currentUser"), id: (v) => `${v}?.id` },
  { re: /^([ \t]*)(?:const|let)\s+\{\s*data\s*:\s*\{\s*user\s*\}\s*(?:,[^}]*)?\}\s*=\s*await\s+[\w.]+\.auth\.getUser\(.*\);?[ \t]*$/gm, id: () => "user?.id" },
];
const IMPORT = 'import { deming } from "cortad";';
const IMPORTS = /^import\b[\s\S]*?['"][^'"\n]+['"];?[ \t]*$/gm;
const NAMED = /^import\s+(?:type\s+)?(?:\w+\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm;
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "test", "tests", "__tests__"]);
const DEEPEST = 6;

// The module each name a file imports by name comes from.
function originsOf(text) {
  const origins = new Map();
  for (const [, names, from] of text.matchAll(NAMED)) {
    for (const spec of names.split(",")) {
      const name = spec.trim().replace(/^type\s+/, "").split(/\s+as\s+/).at(-1);
      if (name) origins.set(name, from);
    }
  }
  return origins;
}

/** The file with deming.identify after each sign-in read, or null when there is none to add. */
export function withIdentify(text) {
  if (text.includes("deming.identify(") || /^\s*["']use client["']/.test(text) || !/^import\b/m.test(text)) return null;
  const origins = originsOf(text);
  const found = READS.filter((r) => !r.call || r.from.test(origins.get(r.call) ?? ""))
    .flatMap(({ re, id }) => [...text.matchAll(re)].map((m) => ({ end: m.index + m[0].length, line: `${m[1]}deming.identify(${id(m[2])});` })));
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
const PLACED = /^[ \t]*deming\.identify\((?:(\w+)\?\.user\?\.id \?\? \1\?\.user\?\.email|\w+\?\.user\?\.(?:id|email)|\w+\.userId|userId|\w+\?\.id)\);\n/gm;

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
