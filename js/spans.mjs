import { EVALS, LIMITS, MODELS, PROMPTS } from "./rules.mjs";

// The lines of one file worth Deming's reading: [start, end, kind], 1-based and inclusive, plus the
// model ids its strings name and whether it is part of the AI at all.

const TRIM = /^[ \t]+/;
const CONTINUES = /(?:=|=>|\(|\bawait|\breturn)$/;
const SIGNATURE_GAP = 3;

const codePoints = (s) => { let n = 0; for (const _ of s) n++; return n; };
const indent = (s) => s.length - s.replace(TRIM, "").length;
const blank = (s) => /^[ \t]*$/.test(s);

export function analyse(path, text, fam) {
  const lines = text.split("\n");
  const last = lines.length;
  const isEval = EVALS.test(path);
  if (fam.name === "text" || (fam.name === "data" && PROMPTS.file.test(path))) {
    if (PROMPTS.file.test(path)) return { spans: [[1, last, "prompt"]], models: [], ai: true };
    if (isEval) return { spans: [[1, last, "eval"]], models: [], ai: true };
    return null;
  }
  if (fam.name === "data" && Buffer.byteLength(text) > LIMITS.dataBytes) return null;
  const hits = [];
  if (fam.anchors) {
    for (const m of text.matchAll(fam.anchors)) {
      const rule = fam.rules[m.findIndex((g, k) => k > 0 && g !== undefined) - 1];
      hits.push({ rule, start: m.index + (m[0][0] === "\n" ? 1 : 0), end: m.index + m[0].length });
    }
  }
  const aiPath = PROMPTS.aiPath.test(path);
  if (!hits.length && !aiPath && !isEval && !PROMPTS.hint.test(text)) return null;

  const { strings, comments, pairs } = fam.lex(text);
  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1) + line.length + 1);
  const lineOf = (offset) => {
    let lo = 0, hi = last - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  const within = (ranges, offset, strict) => {
    let lo = 0, hi = ranges.length - 1, at = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (ranges[mid][0] <= offset) { at = mid; lo = mid + 1; } else hi = mid - 1; }
    return at >= 0 && (strict ? ranges[at][0] < offset : true) && offset < ranges[at][1];
  };
  let opens = null;
  const enclosing = (offset, chars) => {
    let best = -1;
    for (const [open, close] of pairs) if (open < offset && offset < close && open > best && chars.includes(text[open])) best = open;
    return best < 0 ? null : [best, pairs.get(best)];
  };
  const firstOpenFrom = (offset) => {
    opens ??= [...pairs.keys()].filter((o) => text[o] === "(").sort((a, b) => a - b);
    return opens.find((o) => o >= offset) ?? null;
  };
  const statementStart = (line) => {
    for (let k = 0; k < 3 && line > 1; k++) {
      const here = lines[line - 1].replace(TRIM, "");
      const prev = lines[line - 2].replace(/[ \t]+$/, "");
      if (!(here.startsWith(".") || here.startsWith("?.") || CONTINUES.test(prev))) break;
      line--;
    }
    return line;
  };
  const pairSpan = (open, close, line) => [statementStart(Math.min(line, lineOf(open))), lineOf(close)];

  const span = (kind, at, end) => {
    const line = lineOf(at);
    if (kind === "call" || kind === "list") {
      const match = text.slice(at, end);
      const open = at + Math.max(match.lastIndexOf("("), match.lastIndexOf("["), match.lastIndexOf("{"));
      const close = open < at ? undefined : pairs.get(open);
      return close === undefined ? [line, line] : pairSpan(open, close, line);
    }
    if (kind === "object" || kind === "block") {
      const pair = enclosing(at, "{");
      if (pair && lineOf(pair[1]) - lineOf(pair[0]) < LIMITS.objectLines) return pairSpan(pair[0], pair[1], lineOf(pair[0]));
      if (kind === "object") return [line, line];
      let stop = line;
      for (let k = line + 1; k <= last && k - line < LIMITS.blockLines; k++) {
        if (blank(lines[k - 1])) continue;
        if (indent(lines[k - 1]) <= indent(lines[line - 1])) break;
        stop = k;
      }
      return [line, stop];
    }
    if (kind === "call-or-line") {
      const pair = enclosing(at, "(");
      return pair && lineOf(pair[1]) - lineOf(pair[0]) < LIMITS.callLines ? pairSpan(pair[0], pair[1], lineOf(pair[0])) : [line, line];
    }
    if (kind === "decorator") {
      const open = line < last ? firstOpenFrom(starts[line]) : null;
      if (open === null || lineOf(open) > line + SIGNATURE_GAP) return [line, line];
      let stop = lineOf(pairs.get(open));
      const doc = strings.find(([s]) => s >= starts[stop - 1]);
      const triple = doc && ['"""', "'''"].includes(text.slice(doc[2] - 3, doc[2]));
      if (triple && lineOf(doc[0]) <= stop + 1) stop = lineOf(doc[1] - 1);
      return [line, Math.min(stop, line + LIMITS.decoratorLines)];
    }
    return [line, line];
  };

  const spans = [];
  const models = [];
  let ai = aiPath;
  const kept = hits.filter(({ rule, start }) => !within(comments, start, false) && (rule.strings || !within(strings, start, true)));
  if (kept.some(({ rule }) => rule.kind === "model")) ai = true;
  for (const [s, e, cs, ce] of strings) {
    if (ce - cs > 100) continue;
    const value = text.slice(cs, ce);
    if (!MODELS.test(value)) continue;
    ai = true;
    if (!models.includes(value)) models.push(value);
    kept.push({ rule: { kind: "model", span: "call-or-line" }, start: s, end: e });
  }
  for (const [s, e, cs, ce] of strings) {
    if (ce - cs < PROMPTS.min.named) continue;
    const content = text.slice(cs, ce);
    const length = codePoints(content);
    if (length < PROMPTS.min.named) continue;
    const named = PROMPTS.named.test(text.slice(starts[lineOf(s) - 1], s));
    const strong = length >= PROMPTS.min.strong && PROMPTS.strong.test(content);
    const weak = length >= PROMPTS.min.weak && new Set([...content.matchAll(PROMPTS.weak)].map((m) => m[0].toLowerCase())).size >= PROMPTS.min.count;
    if (ai ? named || strong || weak : named && (strong || weak)) spans.push([statementStart(lineOf(s)), lineOf(e - 1), "prompt"]);
  }
  if (spans.length) ai = true;
  for (const { rule, start, end } of kept) {
    if (rule.emit === false || (rule.kind !== "model" && !ai)) continue;
    spans.push([...span(rule.span, start, end), rule.kind]);
  }
  if (isEval) spans.push([1, last, "eval"]);
  return spans.length || ai ? { spans, models, ai } : null;
}
