import { SECRETS } from "./rules.mjs";

export const MASK = "[masked]";

const random = (value) => new Set(value).size >= 10 && /[0-9]/.test(value) && /[A-Za-z]/.test(value);
const newlines = (text, end = text.length) => { let n = 0; for (let i = text.indexOf("\n"); i >= 0 && i < end; i = text.indexOf("\n", i + 1)) n++; return n; };

// Every value in text shaped like a secret, replaced by [masked] and as many line breaks as it had,
// so a line number still points at the same line. found: each one's kind and 0-based line.
export function mask(text) {
  const found = [];
  for (const s of SECRETS) {
    text = text.replace(s.re, (...args) => {
      const [whole] = args;
      const input = args.at(-1);
      const offset = args.at(-2);
      const groups = args.slice(1, -2);
      const before = s.group ? groups.slice(0, s.group - 1).join("") : "";
      const secret = s.group ? groups[s.group - 1] : whole;
      if (s.random && !random(secret)) return whole;
      found.push({ name: s.name, line: newlines(input, offset + before.length) });
      const hidden = MASK + "\n".repeat(newlines(secret));
      return s.group ? before + hidden + groups.slice(s.group).join("") : hidden;
    });
  }
  return { text, found };
}
