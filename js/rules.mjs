import { readFileSync } from "node:fs";
import { lexer } from "./lex.mjs";

// rules.json compiled once. python/cortad/rules.py compiles the same file the same way.
export const RULES = JSON.parse(readFileSync(new URL("../rules.json", import.meta.url), "utf8"));

const P = RULES.prompts;
export const LIMITS = RULES.limits;
export const SKIP_DIRS = new Set(RULES.skip.dirs);
export const SKIP_NAMES = new RegExp(RULES.skip.names);
export const TESTS = new RegExp(RULES.skip.tests);
// The project's own tooling and run output at its root: one-off scripts and reports, not the app's AI.
export const TOOLING = new RegExp(RULES.skip.tooling);
export const CLIENTS = new RegExp(RULES.clients, "g");
export const MODELS = new RegExp(RULES.models);
export const EVALS = new RegExp(RULES.evals);
export const PROMPTS = {
  aiPath: new RegExp(P.aiPath),
  file: new RegExp(P.file),
  named: new RegExp(P.named, "i"),
  hint: new RegExp(P.hint, "i"),
  strong: new RegExp(P.strong, "i"),
  weak: new RegExp(P.weak, "gi"),
  min: { named: P.minNamed, strong: P.minStrong, weak: P.minWeak, count: P.weakCount },
};
export const SECRETS = RULES.secrets.map((s) => ({ ...s, re: new RegExp(s.pattern, "g") }));
export const STACK = RULES.stack.map((s) => ({ ...s, files: new RegExp(s.files), re: new RegExp(s.pattern, s.flags ?? "") }));

const familyOf = new Map(Object.entries(RULES.families).flatMap(([name, f]) => f.ext.map((ext) => [ext, name])));
const families = new Map();

// A family's lexer and its anchors as one pattern, each rule a group of its own, so a single pass
// over a file finds every anchor in it.
export function family(ext) {
  const name = familyOf.get(ext);
  if (!name) return null;
  if (!families.has(name)) {
    const spec = RULES.families[name];
    const rules = name === "text" ? [] : RULES.anchors.filter((a) => (a.families ? a.families.includes(name) : true));
    families.set(name, {
      name,
      lex: lexer(spec),
      rules,
      anchors: rules.length ? new RegExp(rules.map((r) => `(${r.pattern})`).join("|"), "g") : null,
    });
  }
  return families.get(name);
}
