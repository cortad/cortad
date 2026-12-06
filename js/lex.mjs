// One linear pass over a file: where its strings and comments are and which brackets pair up, so a
// quote or a bracket inside either never counts. Enough lexing to cut a call or a prompt out of any
// family in rules.json; no parser. python/cortad/lex.py is the same pass and must stay in step.

const OPEN = "([{";
const CLOSE = ")]}";
const WORD = /[A-Za-z0-9_]/;
const KEYWORDS = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await"]);
const REGEX_AFTER = "(,=:[!&|?{};+-*%<>~^";
// How far down the stack a closing bracket looks for its opener before it is taken as stray.
const REACH = 8;

const classOf = (chars) => `[${[...new Set(chars)].map((c) => ("]\\^-[".includes(c) ? `\\${c}` : c)).join("")}]`;

export function lexer(fam) {
  const starts = [...OPEN, ...CLOSE, ...(fam.quotes ?? []).map((q) => q[0]), ...(fam.line ?? []).map((t) => t[0]),
    ...(fam.block ?? []).map(([o]) => o[0]), ...(fam.heredoc ? ["<"] : []), ...(fam.regex ? ["/"] : [])];
  const ctx = {
    fam,
    special: new RegExp(classOf(starts), "g"),
    char: /'(?:\\[^\n][^'\n]{0,8}|[^\\'\n])'/y,
    heredoc: fam.heredoc === "rb" ? /<<[~-](['"]?)([A-Z_][A-Z0-9_]*)\1/y : /<<<[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/y,
  };
  return (text) => lex(text, ctx);
}

// strings: [start, end, contentStart, contentEnd]; comments: [start, end]; pairs: open -> close.
function lex(text, ctx) {
  const { fam, special } = ctx;
  const n = text.length;
  const strings = [];
  const comments = [];
  const pairs = new Map();
  const stack = [];
  let skip = null;
  let i = 0;
  for (;;) {
    special.lastIndex = i;
    const m = special.exec(text);
    if (!m) break;
    i = m.index;
    if (skip && i >= skip[0]) { i = skip[1]; skip = null; continue; }
    const c = text[i];
    if (fam.line?.some((t) => text.startsWith(t, i)) && !(fam.attr && text.startsWith(fam.attr, i))) {
      const nl = text.indexOf("\n", i);
      const end = nl < 0 ? n : nl;
      comments.push([i, end]);
      i = end;
      continue;
    }
    const block = fam.block?.find(([o]) => text.startsWith(o, i));
    if (block) {
      const close = text.indexOf(block[1], i + block[0].length);
      const end = close < 0 ? n : close + block[1].length;
      comments.push([i, end]);
      i = end;
      continue;
    }
    if (fam.quotes?.some((q) => q[0] === c)) {
      const s = string(text, i, ctx);
      if (s) { strings.push(s); i = s[1]; } else i++;
      continue;
    }
    if (c === "<" && fam.heredoc) {
      const h = here(text, i, ctx);
      if (h) { strings.push(h.string); skip = [h.string[2], h.string[1]]; i = h.after; } else i++;
      continue;
    }
    if (c === "/" && fam.regex) { i = regexEnd(text, i) ?? i + 1; continue; }
    if (OPEN.includes(c)) stack.push(i);
    else if (CLOSE.includes(c)) {
      const want = OPEN[CLOSE.indexOf(c)];
      for (let k = stack.length - 1; k >= Math.max(0, stack.length - REACH); k--) {
        if (text[stack[k]] === want) { pairs.set(stack[k], i); stack.length = k; break; }
      }
    }
    i++;
  }
  return { strings, comments, pairs };
}

// The string opening at i, or null when the quote there opens none: an apostrophe in prose, a Rust
// lifetime, a quote left open at the end of its line.
function string(text, i, { fam, char }) {
  const q = fam.quotes.find((t) => text.startsWith(t, i));
  if (q === "'" && fam.chars) {
    char.lastIndex = i;
    const m = char.exec(text);
    return m ? [i, i + m[0].length, i + 1, i + m[0].length - 1] : null;
  }
  const from = i + q.length;
  if (fam.rawhash !== undefined && q === '"') {
    let h = i;
    while (h > 0 && text[h - 1] === "#") h--;
    let w = h;
    while (w > 0 && WORD.test(text[w - 1])) w--;
    const word = text.slice(w, h);
    if (fam.rawhash === "r" ? /^b?r$/.test(word) : h < i && word === "") {
      const close = `"${"#".repeat(i - h)}`;
      const at = text.indexOf(close, from);
      return at < 0 ? null : [w, at + close.length, from, at];
    }
  }
  let w = i;
  while (w > 0 && WORD.test(text[w - 1])) w--;
  const word = text.slice(w, i);
  if (q === "`") {
    const end = fam.template ? template(text, i) : closeAt(text, "`", from, false);
    return end < 0 ? null : [i, end, from, end - 1];
  }
  if (word && !(fam.prefixes && word.length <= 3 && [...word].every((ch) => fam.prefixes.includes(ch)))) return null;
  let p = w;
  while (fam.verbatim && p > 0 && "@$".includes(text[p - 1])) p--;
  const verbatim = text.slice(p, w).includes("@");
  const end = q.length === 3 ? closeAt(text, q, from, true) : verbatim ? verbatimEnd(text, from) : lineString(text, q, from, fam.multiline);
  return end < 0 ? null : [p, end, from, end - q.length];
}

function closeAt(text, q, from, escapes) {
  for (let j = from; j < text.length; j++) {
    if (escapes && text[j] === "\\") { j++; continue; }
    if (text.startsWith(q, j)) return j + q.length;
  }
  return -1;
}

function lineString(text, q, from, multiline) {
  for (let j = from; j < text.length; j++) {
    const c = text[j];
    if (c === "\\") { j++; continue; }
    if (c === q) return j + 1;
    if (c === "\n" && !multiline) return -1;
  }
  return -1;
}

function verbatimEnd(text, from) {
  for (let j = from; j < text.length; j++) {
    if (text[j] !== '"') continue;
    if (text[j + 1] === '"') { j++; continue; }
    return j + 1;
  }
  return -1;
}

// A JavaScript template and its ${} holes, which may hold strings and templates of their own.
function template(text, i) {
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === "\\") { j++; continue; }
    if (c === "`") return j + 1;
    if (c === "$" && text[j + 1] === "{") {
      const e = hole(text, j + 2);
      if (e < 0) return -1;
      j = e - 1;
    }
  }
  return -1;
}

function hole(text, from) {
  let depth = 1;
  for (let j = from; j < text.length; j++) {
    const c = text[j];
    if (c === "`") { const e = template(text, j); if (e < 0) return -1; j = e - 1; continue; }
    if (c === "'" || c === '"') { const e = lineString(text, c, j + 1, false); if (e > 0) j = e - 1; continue; }
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return j + 1;
  }
  return -1;
}

// A heredoc's body is the string; the rest of the line that opens it is code, lexed as usual.
function here(text, i, { fam, heredoc }) {
  heredoc.lastIndex = i;
  const m = heredoc.exec(text);
  if (!m) return null;
  const id = m[2];
  const body = text.indexOf("\n", i) + 1;
  if (body === 0) return null;
  for (let at = body; at < text.length;) {
    const nl = text.indexOf("\n", at);
    const lineEnd = nl < 0 ? text.length : nl;
    const trimmed = text.slice(at, lineEnd).replace(/^[ \t]+|[ \t]+$/g, "");
    if (fam.heredoc === "rb" ? trimmed === id : trimmed.startsWith(id) && !WORD.test(trimmed[id.length] ?? "")) {
      return { string: [i, lineEnd, body, at], after: i + m[0].length };
    }
    if (nl < 0) break;
    at = nl + 1;
  }
  return null;
}

function regexEnd(text, i) {
  let p = i - 1;
  while (p >= 0 && " \t\r\n".includes(text[p])) p--;
  if (p >= 0 && !REGEX_AFTER.includes(text[p])) {
    let w = p;
    while (w >= 0 && WORD.test(text[w])) w--;
    if (!KEYWORDS.has(text.slice(w + 1, p + 1))) return null;
  }
  let inClass = false;
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === "\n") return null;
    if (c === "\\") { j++; continue; }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      let e = j + 1;
      while (e < text.length && /[a-z]/.test(text[e])) e++;
      return e;
    }
  }
  return null;
}
