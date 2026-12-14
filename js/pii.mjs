// Secrets and personal identifiers, masked in every word a turn carries before it leaves the app. The
// same list Cortad's server applies again on receipt (src/ingest/redact.ts in the API), in the same
// order; python/cortad/pii.py holds the Python copy and test/parity.test.mjs keeps the three in step.
// Built into one pattern, so each text is read once.

export const PII = [
  ["key", "-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\\s\\S]{0,8192}?-----END [A-Z ]{0,40}PRIVATE KEY-----"],
  ["jwt", "\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}"],
  ["aws", "\\b(?:AKIA|ASIA|AIDA|AROA|AGPA)[0-9A-Z]{16}\\b"],
  ["github", "\\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\\b"],
  ["slack", "\\bxox[abposr]-[A-Za-z0-9-]{10,}"],
  ["gcp", "\\bAIza[0-9A-Za-z_-]{35}\\b"],
  ["apikey", "\\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}"],
  ["auth", "\\b[Bb][Ee][Aa][Rr][Ee][Rr]\\s+[A-Za-z0-9._~+/=-]{12,}"],
  ["url-cred", "(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}://[^\\s/@:]{1,256}:[^\\s/@]{1,256}@"],
  ["email", "(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\\.[A-Za-z0-9-]{1,63})*\\.[A-Za-z]{2,24}\\b"],
  ["ssn", "\\b\\d{3}-\\d{2}-\\d{4}\\b"],
  ["card", "\\b\\d(?:[ -]?\\d){12,18}\\b"],
  ["iban", "\\b[A-Z]{2}\\d{2}[A-Z0-9]{11,30}\\b"],
  ["phone", "\\+\\d[\\d ()-]{6,}\\d|\\b\\(?\\d{3}\\)?[ .-]\\d{3}[ .-]\\d{4}\\b|\\b0[1-9](?:[ -]?\\d){7,10}\\b"],
  ["ip", "\\b\\d{1,3}(?:\\.\\d{1,3}){3}\\b"],
  ["token", "[A-Za-z0-9_-]{32,}"],
];

// A card number is one only if its digits pass the Luhn check. A card candidate that fails the Luhn
// check is not masked as a card. The kinds after card are tried at its start, and the scan goes on from
// the first separator inside it, so a number at its start or inside it is still found, as in
// 415-555-0100 1234, order 12345 123-45-6789 and on 05-12-2026 07 92 00 45 66. Spans that overlap are
// masked as one, under the label of the first, so a date written right before a number can be masked
// with it: on 05-12-2026 07 92 00 45 66 gives on [redacted:phone]. A phone number that starts with 0 right after a digit and a "." is a decimal's fraction, as in
// 0.0123456789, and one that is exactly dd-mm-yyyy and an hour, followed by a ":", is a date and its
// time, as in 05-11-2026 09:15; any other is masked, "Tel.0792004566" and 07-92-004566 included.
// Checked here rather than by lookaround, which Go's expressions lack.
const DATE_HOUR = /^\d{2}-\d{2}-\d{4} \d{1,2}$/;
const phone = (match, text, index) =>
  !(DATE_HOUR.test(match) && text[index + match.length] === ":") && !(match[0] === "0" && /[0-9]\.$/.test(text.slice(Math.max(0, index - 2), index)));

const alternation = (kinds) => kinds.map(([, p]) => `(${p})`).join("|");
const ANY = new RegExp(alternation(PII), "g");
const AFTER_CARD = PII.slice(PII.findIndex(([label]) => label === "card") + 1);
const AT_START = new RegExp(alternation(AFTER_CARD), "y");

// Where the scan goes on after a card candidate that fails the Luhn check: its first separator, or its end.
const resume = (index, match) => {
  const separator = match.search(/[ -]/);
  return index + (separator < 0 ? match.length : separator);
};

// The span a match of one of kinds makes, or null for a phone match that is a decimal or a date.
const spanOf = (kinds, m, text) => {
  const label = kinds[m.slice(1).findIndex((g) => g !== undefined)][0];
  return label === "phone" && !phone(m[0], text, m.index) ? null : { label, index: m.index, end: m.index + m[0].length };
};

// Each span found in text, in order of where it starts. Spans can overlap.
function* candidates(text) {
  const pattern = new RegExp(ANY);
  const start = new RegExp(AT_START);
  for (let m; (m = pattern.exec(text)); ) {
    const span = spanOf(PII, m, text);
    if (span?.label === "card" && !luhn(m[0].replace(/[^0-9]/g, ""))) {
      start.lastIndex = m.index;
      const s = start.exec(text);
      const at = s && spanOf(AFTER_CARD, s, text);
      if (at) yield at;
      pattern.lastIndex = resume(m.index, m[0]);
    } else if (span) yield span;
  }
}

// Each span to mask in text, in order, as { label, index, end }, with overlapping spans joined under the
// first one's label.
function* spans(text) {
  let open = null;
  for (const span of candidates(text)) {
    if (open && span.index < open.end) open.end = Math.max(open.end, span.end);
    else {
      if (open) yield open;
      open = { ...span };
    }
  }
  if (open) yield open;
}

export function scrub(text) {
  if (typeof text !== "string" || text.length < 7) return text;
  let out = "";
  let last = 0;
  for (const { label, index, end } of spans(text)) {
    out += `${text.slice(last, index)}[redacted:${label}]`;
    last = end;
  }
  return out + text.slice(last);
}

// The one pattern a value under a kept name (an id, a name) still goes through: either can be an email
// address, and masking one leaves every other id as the evaluation needs it.
const EMAIL = new RegExp(PII.find(([label]) => label === "email")[1], "g");
export const emails = (text) => (typeof text === "string" && text.length >= 7 ? text.replace(EMAIL, "[redacted:email]") : text);

// Personal details in a text, by label and position: what describe reports and leaves in place, since an
// app's own prompts may carry its support address or phone number on purpose.
const PERSONAL = new Set(["email", "phone", "ssn", "card", "iban"]);
export function personal(text) {
  if (typeof text !== "string") return [];
  return [...spans(text)].filter(({ label }) => PERSONAL.has(label)).map(({ label, index }) => ({ label, index }));
}

function luhn(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let v = digits.charCodeAt(i) - 48;
    if (double) { v *= 2; if (v > 9) v -= 9; }
    sum += v;
    double = !double;
  }
  return digits.length >= 13 && sum % 10 === 0;
}
