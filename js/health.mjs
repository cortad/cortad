import { emails, scrub } from "./pii.mjs";

// What CORTAD_MASK=health masks on top of js/pii.mjs: the identifiers a health conversation carries.
// Each pattern is (cue)(value): the cue stays so the sentence still reads, the value goes. Applied in
// this order after scrub, one pattern at a time. Every runtime and Cortad's server keep this list as
// written: no lookaround and no flags, \b and \d as ASCII, [ \t] for space, so RE2 reads it as well.
// A name is found by what is said around it; a name said bare is masked only when the app hides it.

const UPPER = "A-Z\\u00C0-\\u00D6\\u00D8-\\u00DE";
const LETTER = "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F'\\u2019-";
const LOWER = "a-z\\u00DF-\\u00F6\\u00F8-\\u00FF";
const WORD = `[${UPPER}](?:\\.|[${LETTER}]*)`;
const CAPITALIZED = `${WORD}(?:[ \\t]{1,8}${WORD}){0,3}`;
const NAME = `(?:${CAPITALIZED}|[${LOWER}][${LETTER}]*(?:[ \\t]{1,8}[${LOWER}][${LETTER}]*)?)`;
const MONTH = "(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const OVER_89 = "(?:9\\d|1[0-4]\\d)";

export const HEALTH = [
  ["url", `()(\\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\\.)[^ \\t\\r\\n"'<>]{0,2048}[^ \\t\\r\\n"'<>.,;:!?)\\]])`],
  ["id", `(\\b(?:MRN|NHS|NPI|VIN|[Mm]edical[ \\t]{1,8}[Rr]ecord|[Mm]ember|[Pp]olicy|[Aa]ccount|[Aa]cct|[Ll]icen[cs]e|[Pp]atient|[Cc]laim|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \\t]{1,8}[Pp]lan|[Cc]ertificate|[Ss]erial|[Pp]late)(?:[ \\t]{0,8}(?:ID|Id|id|[Nn]o\\.?|[Nn]umber|#))?[ \\t]{0,8}[:#=]?[ \\t]{0,8})(\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\\d[A-Za-z0-9-]{1,40})`],
  ["id", "()(\\b[A-Za-z]{0,3}\\d{6,}\\b)"],
  ["date", "()(\\b(?:\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}(?:T\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2}))\\b)"],
  ["date", `()(\\b(?:${MONTH}[ \\t]{1,8}${DAY}(?:,?[ \\t]{1,8}\\d{4})?|${DAY}[ \\t]{1,8}(?:of[ \\t]{1,8})?${MONTH}(?:,?[ \\t]{1,8}\\d{4})?|${MONTH},?[ \\t]{1,8}\\d{4})\\b)`],
  ["age", `()(\\b${OVER_89}[ \\t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{0,8}[Oo]ld)?\\b)`],
  ["age", `(\\b[Aa]ged?[ \\t]{0,8}:?[ \\t]{0,8})(${OVER_89}\\b)`],
  ["address", "()(\\b\\d{1,6}[A-Za-z]?[ \\t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \\t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\\b\\.?)"],
  ["address", "(\\b(?:(?:ZIP|[Zz]ip)(?:[ \\t]?[Cc]ode)?|[Pp]ost(?:al)?[ \\t]?[Cc]ode)[ \\t]{0,8}:?[ \\t]{0,8})(\\d{5}(?:-\\d{4})?\\b|[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]?\\d[A-Z]{2}\\b)"],
  ["address", "()(\\b[A-Z]{2}[ \\t]{1,8}\\d{5}(?:-\\d{4})?\\b|\\b[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]\\d[A-Z]{2}\\b)"],
  ["name", `(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{1,8})(${CAPITALIZED})`],
  ["name", `(\\b(?:[Mm]y[ \\t]{1,8}name[ \\t]{1,8}is|[Mm]y[ \\t]{1,8}name's|[Nn]ame[ \\t]{1,8}is|[Cc]all[ \\t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{0,8}[Nn]ame[ \\t]{0,8}[:=]|[Pp]atient[ \\t]{0,8}[:=]|[Ss]urname[ \\t]{0,8}[:=]?)[ \\t]{0,8})(${NAME})`],
  ["name", `(\\b(?:I[ \\t]{1,8}am|I'm|I\\u2019m|[Tt]his[ \\t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{1,8}you)[ \\t]{0,8},?[ \\t]{1,8})(${CAPITALIZED})`],
];

// A value under one of these keys is the identifier itself, whatever it reads as: in JSON the app or a
// tool hands a model, and in JSON written out as text. Keys compare without case, "_", "-" or spaces.
const KEYS = [
  ["name", /^(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)$/],
  ["date", /^(?:dob|dateofbirth|birthdate|birthday)$/],
  ["address", /^(?:address(?:line\d?)?|streetaddress|street|city|town|zip|zipcode|postalcode|postcode)$/],
  ["id", /^(?:mrn|medicalrecordnumber|nhsnumber|memberid|policynumber|insuranceid)$/],
];

export function keyed(key) {
  if (typeof key !== "string" || key.length > 40) return undefined;
  const plain = key.replace(/[ _-]/g, "").toLowerCase();
  return KEYS.find(([, re]) => re.test(plain))?.[0];
}

const COMPILED = HEALTH.map(([label, p]) => [new RegExp(p, "g"), `$1[redacted:${label}]`]);
const KEYED_TEXT = /("([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t]*:[ \t]*")([^"\\\n]+)/g;

export function health(text) {
  if (typeof text !== "string" || text.length < 2) return text;
  text = text.replace(KEYED_TEXT, (match, head, key) => {
    const label = keyed(key);
    return label ? `${head}[redacted:${label}]` : match;
  });
  for (const [re, to] of COMPILED) text = text.replace(re, to);
  return text;
}

// The mask for one turn's strings, as js/encode.mjs takes it: js/pii.mjs's, then with health on this
// list's, then the words the app hid on the turn. A kept name's value is masked for emails and hidden
// words alone, and with health on, a key above masks everything under it.
export function cleaner(on, words) {
  const hide = hidden(words);
  if (!on && !hide) return scrub;
  const clean = (text) => {
    const out = on ? health(scrub(text)) : scrub(text);
    return hide ? hide(out) : out;
  };
  if (hide) clean.kept = (text) => hide(emails(text));
  if (on) clean.under = whole;
  return clean;
}

// With health on, the mask for everything under a key keyed names, numbers too.
function whole(key) {
  const label = keyed(key);
  if (!label) return undefined;
  const mask = (text) => (text === "" ? text : `[redacted:${label}]`);
  mask.whole = true;
  return mask;
}

// The words an app hides on a turn (deming.hide): each whole phrase and each word of it, two letters or
// more, wherever it stands as a word, in any case. They stay in the app and never leave it.
const MOST_HIDDEN = 100;
const LONGEST = 200;
const SPECIAL = /[.*+?^${}()|[\]\\]/g;
// Only a Latin letter or a digit beside a match makes it part of a longer word: scripts written without
// spaces between words, Chinese say, are masked wherever the words stand.
const latin = /[A-Za-z0-9À-ÖØ-öø-ɏ]/;

export function hidden(words) {
  if (!words?.size) return undefined;
  const all = new Set();
  const long = (w) => [...w].length >= 2;
  for (const phrase of words) {
    const p = phrase.trim();
    if (long(p)) all.add(p);
    for (const w of p.split(/\s+/)) if (long(w)) all.add(w);
  }
  if (!all.size) return undefined;
  const re = new RegExp([...all].sort((a, b) => b.length - a.length).map((w) => w.replace(SPECIAL, "\\$&")).join("|"), "giu");
  return (text) => (typeof text !== "string" ? text : text.replace(re, (match, offset, whole) => (
    latin.test(whole[offset - 1] ?? "") || latin.test(whole[offset + match.length] ?? "") ? match : "[redacted:hidden]"
  )));
}

export function hide(turnWords, phrases) {
  for (const p of phrases) {
    if (typeof p !== "string" || turnWords.size >= MOST_HIDDEN) continue;
    const trimmed = [...p.trim()].slice(0, LONGEST).join("");
    if (trimmed) turnWords.add(trimmed);
  }
  return turnWords;
}
