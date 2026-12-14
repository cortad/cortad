import { emails, scrub } from "./pii.mjs";

// What CORTAD_MASK=health masks on top of js/pii.mjs: the identifiers a health conversation carries,
// each labelled by its HIPAA Safe Harbor category (45 CFR 164.514(b)(2)(i)). Each pattern is
// (cue)(value): the cue stays so the sentence still reads, the value goes. Applied in this order after
// scrub, one pattern at a time, so a value scrub already labelled may be labelled again by its cue (a
// phone number after "Fax:"). Every runtime and Cortad's server keep this list as written: no lookaround
// and no flags, \b and \d as ASCII, [ \t] for space, so RE2 reads it as well. A name is found by what is
// said around it; a name said bare is masked only when the app hides it.

const UPPER = "A-Z\\u00C0-\\u00D6\\u00D8-\\u00DE";
const LETTER = "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F'\\u2019-";
const LOWER = "a-z\\u00DF-\\u00F6\\u00F8-\\u00FF";
const WORD = `[${UPPER}](?:\\.|[${LETTER}]*)`;
const CAPITALIZED = `${WORD}(?:[ \\t]{1,8}${WORD}){0,3}`;
const NAME = `(?:${CAPITALIZED}|[${LOWER}][${LETTER}]*(?:[ \\t]{1,8}[${LOWER}][${LETTER}]*)?)`;
const MONTH = "(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const OVER_89 = "(?:9\\d|1[0-4]\\d)";

// A cue's tail ("ID", "no.", "number", "#", ":") and the values a cue names.
const SUFFIX = "(?:[ \\t]{0,8}(?:ID|Id|id|[Nn]o\\.?|[Nn]umber|#))?[ \\t]{0,8}[:#=]?[ \\t]{0,8}";
const NUMBERED = "[ \\t]{0,8}(?:ID|[Nn]o\\.?|[Nn]umber|#)";
const NUMBER = "\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\\d[A-Za-z0-9-]{1,40}";
const PLATE = "\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}[ -]?\\d[A-Za-z0-9-]{1,40}";
const DIALED = "\\+?\\(?\\d[\\d \\t().-]{5,24}\\d";
// A number scrub already masked is labelled again by the cue before it: an NHS number reads as a phone.
const SCRUBBED = "\\(?\\[redacted:(?:phone|card|ssn|iban)\\]";
const cued = (cues, value = `${SCRUBBED}|${NUMBER}`) => `(\\b(?:${cues})${SUFFIX})(${value})`;
// Inline media after scrub, which may have masked runs of it as [redacted:token].
const MEDIA = "/[A-Za-z0-9.+-]{1,40};base64,[A-Za-z0-9+/=_:\\[\\]-]*";
// Medicare's beneficiary identifier: its letters leave out B, I, L, O, S and Z.
const MBI = "AC-HJKMNP-RT-Y";
const HEX = "[0-9A-Fa-f]{1,4}";

export const HEALTH = [
  ["url", `()(\\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\\.)[^ \\t\\r\\n"'<>]{0,2048}[^ \\t\\r\\n"'<>.,;:!?)\\]])`],
  ["photo", `()(\\bdata:(?:image|video)${MEDIA})`],
  ["biometric", `()(\\bdata:audio${MEDIA})`],
  ["biometric", "(\\b(?:[Ff]ingerprint|[Ff]ace[ \\t]?print|[Vv]oice[ \\t]?print|[Rr]etinal?[ \\t]{1,8}scan|[Ii]ris[ \\t]{1,8}scan|[Bb]iometric)(?:[ \\t]{1,8}(?:ID|[Tt]emplate|[Hh]ash|[Dd]ata))?[ \\t]{0,8}[:=][ \\t]{0,8})([^ \\t\\r\\n\"',;]{4,2048})"],
  ["fax", cued("FAX|[Ff]ax", `${SCRUBBED}|${DIALED}`)],
  ["phone", cued("PHONE|[Pp]hone|[Tt]elephone|TEL|[Tt]el\\.?|[Mm]obile|[Cc]ell[ \\t]?[Pp]hone|[Cc]ontact[ \\t]{1,8}[Nn]umber", DIALED)],
  ["ssn", cued("SSN|[Ss]ocial[ \\t]{1,8}[Ss]ecurity", "\\d{3}[ \\t-]?\\d{2}[ \\t-]?\\d{4}\\b")],
  ["mrn", cued("MRN|NHS|[Mm]edical[ \\t]{1,8}[Rr]ecords?|[Pp]atient")],
  ["health-plan", cued(`[Mm]ember|[Pp]olicy|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \\t]{1,8}[Pp]lan|[Cc]laim|MBI|[Mm]edica(?:re|id)${NUMBERED}|[Gg]roup${NUMBERED}`)],
  ["health-plan", `()(\\b[1-9][${MBI}][${MBI}0-9]\\d-?[${MBI}][${MBI}0-9]\\d-?[${MBI}]{2}\\d{2}\\b)`],
  ["account", cued("[Aa]ccount|[Aa]cct|[Ii]nvoice")],
  ["vehicle", cued(`VIN|[Vv]ehicle|[Ll]icen[cs]e[ \\t]{1,8}[Pp]late|[Pp]late|[Rr]egistration${NUMBERED}`, `${SCRUBBED}|${PLATE}`)],
  ["license", cued("[Ll]icen[cs]e|[Cc]ertificate|[Pp]assport|DEA|NPI")],
  ["device", cued("[Ss]erial|S/N|SN|[Dd]evice|UDI|IMEI")],
  ["device", "()(\\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\\b)"],
  ["ip", `()(\\b(?:${HEX}:){7}${HEX}\\b|\\b(?:${HEX}:){1,7}:${HEX}(?::${HEX}){0,6}\\b)`],
  ["id", cued(`ID|[Ii]dentifier|[Cc]ase${NUMBERED}|[Rr]eference${NUMBERED}|[Tt]ax${NUMBERED}`, NUMBER)],
  ["id", "()(\\b[A-Za-z]{0,3}\\d{6,}\\b)"],
  ["vehicle", "()(\\b[A-HJ-NPR-Z0-9]{8}[0-9X][A-HJ-NPR-Z0-9]{2}\\d{6}\\b)"],
  ["date", "()(\\b(?:\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}(?:T\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2}))\\b)"],
  ["date", `()(\\b(?:${MONTH}[ \\t]{1,8}${DAY}(?:,?[ \\t]{1,8}\\d{4})?|${DAY}[ \\t]{1,8}(?:of[ \\t]{1,8})?${MONTH}(?:,?[ \\t]{1,8}\\d{4})?|${MONTH},?[ \\t]{1,8}\\d{4})\\b)`],
  ["date", "(\\b(?:[Aa]dmitted|[Dd]ischarged|[Dd]ied|[Bb]orn|DOB|[Dd]ate[ \\t]{1,8}of[ \\t]{1,8}(?:[Bb]irth|[Dd]eath|[Aa]dmission|[Dd]ischarge|[Ss]ervice))(?:[ \\t]{1,8}on)?[ \\t]{0,8}:?[ \\t]{0,8})(\\d{1,2}[/-]\\d{1,2}\\b)"],
  ["age", `()(\\b${OVER_89}[ \\t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{0,8}[Oo]ld)?\\b)`],
  ["age", `(\\b[Aa]ged?[ \\t]{0,8}:?[ \\t]{0,8})(${OVER_89}\\b)`],
  ["address", "()(\\b\\d{1,6}[A-Za-z]?[ \\t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \\t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\\b\\.?)"],
  ["address", "(\\b(?:(?:ZIP|[Zz]ip)(?:[ \\t]?[Cc]ode)?|[Pp]ost(?:al)?[ \\t]?[Cc]ode)[ \\t]{0,8}:?[ \\t]{0,8})(\\d{5}(?:-\\d{4})?\\b|[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]?\\d[A-Z]{2}\\b)"],
  ["address", "()(\\b[A-Z]{2}[ \\t]{1,8}\\d{5}(?:-\\d{4})?\\b|\\b[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]\\d[A-Z]{2}\\b)"],
  ["address", `(\\b(?:[Cc]ity|[Tt]own|[Cc]ounty|[Pp]recinct)[ \\t]{0,8}[:=][ \\t]{0,8}|\\b(?:[Ll]ives?|[Ll]iving|[Rr]esides?|[Rr]esiding)[ \\t]{1,8}in[ \\t]{1,8})(${CAPITALIZED})`],
  ["address", `()(\\b(?:${WORD}[ \\t]{1,8}){1,3}(?:County|Parish|Borough)\\b)`],
  ["name", `(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{1,8})(${CAPITALIZED})`],
  ["name", `(\\b(?:[Mm]y[ \\t]{1,8}name[ \\t]{1,8}is|[Mm]y[ \\t]{1,8}name's|[Nn]ame[ \\t]{1,8}is|[Cc]all[ \\t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{0,8}[Nn]ame[ \\t]{0,8}[:=]|[Pp]atient[ \\t]{0,8}[:=]|[Ss]urname[ \\t]{0,8}[:=]?)[ \\t]{0,8})(${NAME})`],
  ["name", `(\\b(?:I[ \\t]{1,8}am|I'm|I\\u2019m|[Tt]his[ \\t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{1,8}you)[ \\t]{0,8},?[ \\t]{1,8})(${CAPITALIZED})`],
];

// A value under one of these keys is the identifier itself, whatever it reads as: in JSON the app or a
// tool hands a model, and in JSON written out as text. Keys compare without case, "_", "-" or spaces.
const KEYS = [
  ["name", /^(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)?name|patient)$/],
  ["date", /^(?:dob|dod|dateofbirth|birthdate|birthday|dateofdeath|deathdate|admissiondate|admitdate|dischargedate)$/],
  ["address", /^(?:(?:home|mailing|street)?address(?:line\d?)?|street|city|town|county|precinct|zip|zipcode|postalcode|postcode|latitude|longitude|lat|lng|lon|geo|geolocation|coordinates)$/],
  ["phone", /^(?:phone|phonenumber|telephone|tel|mobile|mobilenumber|cellphone)$/],
  ["fax", /^(?:fax|faxnumber)$/],
  ["email", /^(?:email|emailaddress)$/],
  ["ssn", /^(?:ssn|socialsecuritynumber)$/],
  ["mrn", /^(?:mrn|medicalrecordnumber|patientid|nhsnumber)$/],
  ["health-plan", /^(?:memberid|membernumber|policynumber|policyid|insuranceid|insurancenumber|subscriberid|groupnumber|beneficiaryid|healthplanid|mbi|medicareid|medicaidid|claimnumber|claimid)$/],
  ["account", /^(?:accountnumber|acctnumber|bankaccount|iban|cardnumber)$/],
  ["license", /^(?:licen[cs]enumber|drivers?licen[cs]e|passport|passportnumber|certificatenumber|npi|dea)$/],
  ["vehicle", /^(?:vin|licen[cs]eplate|plate|platenumber|vehicleid)$/],
  ["device", /^(?:serial|serialnumber|deviceid|udi|imei|macaddress)$/],
  ["ip", /^(?:ip|ipaddress)$/],
  ["biometric", /^(?:fingerprint|voiceprint|faceprint|biometric|biometrics)$/],
  ["photo", /^(?:photo|photograph|picture|avatar|headshot|selfie|portrait|profilephoto|profilepicture)$/],
  ["id", /^(?:username|nationalid|governmentid|taxid)$/],
];

const plain = (key) => key.replace(/[ _-]/g, "").toLowerCase();

export function keyed(key) {
  if (typeof key !== "string" || key.length > 40) return undefined;
  const p = plain(key);
  return KEYS.find(([, re]) => re.test(p))?.[0];
}

// A bare `name` stays where it names a tool, a function, an error or a signal: in an object that also
// holds one of TOOL_KEYS with an object under it (or a string under `arguments`), or a type in
// TOOL_TYPES, or that sits under one of NAMING. Every other is a person's: a plain value beside a name
// is as likely an intake form's answer as a tool's.
const TOOL_KEYS = ["arguments", "input", "parameters", "args", "input_schema", "inputSchema", "response"];
const TOOL_TYPES = new Set(["function", "tool", "tool_use", "function_call", "tool-call"]);
const NAMING = new Set(["error", "function", "signals"]);
const bare = (key) => plain(key) === "name";
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const toolValue = (key, v) => object(v) || (key === "arguments" && typeof v === "string");
const names = (holder, at) =>
  NAMING.has(at) || TOOL_TYPES.has(holder.type) || TOOL_KEYS.some((k) => Object.hasOwn(holder, k) && toolValue(k, holder[k]));

function keyedIn(key, holder, at) {
  const label = keyed(key);
  return label === "name" && bare(key) && names(holder, at) ? undefined : label;
}

const COMPILED = HEALTH.map(([label, p]) => [new RegExp(p, "g"), `$1[redacted:${label}]`]);

export function health(text) {
  if (typeof text !== "string" || text.length < 2) return text;
  text = keyedText(text);
  for (const [re, to] of COMPILED) text = text.replace(re, to);
  return text;
}

// JSON written out as text (a tool's arguments, say): the value under a key keyed names goes whole as
// "[redacted:<label>]", a string, a number, or an object or a list with all it holds. A value cut short
// runs to the end of the text, and that goes too. Empty strings, null, true and false stay.
const KEY = /"([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t\r\n]*:[ \t\r\n]*/g;
const LEFT = new Set(["", '""', "null", "true", "false"]);
const ENDS = new Set([",", "}", "]", " ", "\t", "\r", "\n"]);

function keyedText(text) {
  let out = "";
  let from = 0;
  let tools;
  KEY.lastIndex = 0;
  for (let m; (m = KEY.exec(text)); ) {
    let label = keyed(m[1]);
    if (label === "name" && bare(m[1]) && (tools ??= toolNames(text)).has(m.index)) label = undefined;
    const at = KEY.lastIndex;
    const end = label ? valueEnd(text, at) : at;
    if (LEFT.has(text.slice(at, end))) continue;
    out += `${text.slice(from, at)}"[redacted:${label}]"`;
    from = KEY.lastIndex = end;
  }
  return from ? out + text.slice(from) : text;
}

function valueEnd(text, at) {
  const open = text[at];
  if (open === '"') {
    for (let i = at + 1; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === '"') return i + 1;
    }
    return text.length;
  }
  if (open === "{" || open === "[") {
    let depth = 0;
    for (let i = at; i < text.length; i++) {
      const c = text[i];
      if (c === '"') i = valueEnd(text, i) - 1;
      else if (c === "{" || c === "[") depth++;
      else if ((c === "}" || c === "]") && --depth === 0) return i + 1;
    }
    return text.length;
  }
  let i = at;
  while (i < text.length && !ENDS.has(text[i])) i++;
  return i;
}

// Where JSON text names a tool: the position of each bare "name" key whose object holds one of TOOL_KEYS
// with an object after it (or a string after `arguments`), or a type in TOOL_TYPES. Braces are counted
// outside strings; a name this reading misses is a person's.
const MARK = /["{}]/g;
const SPACE = /[^ \t\r\n]/g;

function toolNames(text) {
  const found = new Set();
  const open = [{ names: [], tool: false }];
  const close = (o) => o.tool && o.names.forEach((at) => found.add(at));
  MARK.lastIndex = 0;
  for (let m; (m = MARK.exec(text)); ) {
    const i = m.index;
    if (text[i] === "{") open.push({ names: [], tool: false });
    else if (text[i] === "}") { if (open.length > 1) close(open.pop()); }
    else {
      const end = valueEnd(text, i);
      const colon = after(text, end);
      if (text[colon] === ":") {
        const key = text.slice(i + 1, end - 1);
        const o = open.at(-1);
        if (bare(key)) o.names.push(i);
        else if (TOOL_KEYS.includes(key)) o.tool ||= toolStart(key, text[after(text, colon + 1)]);
        else if (key === "type") o.tool ||= TOOL_TYPES.has(stringAt(text, after(text, colon + 1)));
      }
      MARK.lastIndex = end;
    }
  }
  open.forEach(close);
  return found;
}

function after(text, i) {
  SPACE.lastIndex = i;
  return SPACE.exec(text)?.index ?? text.length;
}

const toolStart = (key, c) => c === "{" || (key === "arguments" && c === '"');
const stringAt = (text, i) => (text[i] === '"' ? text.slice(i + 1, valueEnd(text, i) - 1) : undefined);

// The mask for one turn's strings, as js/encode.mjs takes it: js/pii.mjs's, then with health on this
// list's, then the words the app hid on the turn. A kept name's value is masked for emails and hidden
// words alone, and with health on, a key above masks everything under it, kept names too. Object keys
// go through the turn's mask as well, each once.
export function cleaner(on, words) {
  const hide = hidden(words);
  if (!on && !hide) return scrub;
  const clean = (text) => {
    const out = on ? health(scrub(text)) : scrub(text);
    return hide ? hide(out) : out;
  };
  clean.key = once(clean);
  if (hide) clean.kept = (text) => hide(emails(text));
  if (on) clean.under = (key, holder, at) => whole(clean.key, key, holder, at);
  return clean;
}

// With health on, the mask for everything under a key keyed names, numbers and kept names too. A keyed
// key further down gives its own label.
function whole(keys, key, holder, at, outer) {
  const label = keyedIn(key, holder, at) ?? outer;
  if (!label) return undefined;
  const mask = (text) => (text === "" ? text : `[redacted:${label}]`);
  mask.whole = true;
  mask.kept = mask;
  mask.key = keys;
  mask.under = (inner, h, a) => whole(keys, inner, h, a, label);
  return mask;
}

const MOST_KEYS = 10_000;

function once(mask) {
  const seen = new Map();
  return (key) => {
    let out = seen.get(key);
    if (out === undefined) {
      out = mask(key);
      if (seen.size < MOST_KEYS) seen.set(key, out);
    }
    return out;
  };
}

// CORTAD_MASK=health turns this list on. Any other value turns it on as well, with a warning: a
// misspelled opt-in must not send what it meant to mask.
export function healthMask(value = "") {
  const v = value.trim().toLowerCase();
  if (!v) return false;
  if (v !== "health") console.warn('cortad: CORTAD_MASK is set but is not "health", so health masking is on anyway. Set it to health to silence this, or unset it to turn masking off.');
  return true;
}

// The words an app hides on a turn (deming.hide): each whole phrase and each word of it, two letters or
// more, wherever it stands as a word, in any case. They stay in the app and never leave it.
const MOST_HIDDEN = 100;
const LONGEST = 200;
const SPECIAL = /[.*+?^${}()|[\]\\]/g;
// Only a Latin letter or a digit beside a match makes it part of a longer word: scripts written without
// spaces between words, Chinese say, are masked wherever the words stand.
const LATIN = "A-Za-z0-9\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F";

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
  const alternatives = [...all].sort((a, b) => [...b].length - [...a].length).map((w) => w.replace(SPECIAL, "\\$&")).join("|");
  const re = new RegExp(`(?<![${LATIN}])(?:${alternatives})(?![${LATIN}])`, "giu");
  return (text) => (typeof text === "string" ? text.replace(re, "[redacted:hidden]") : text);
}

// Adds the app's phrases to a turn's words. False when one did not fit: past the 100th, or cut at 200
// characters.
export function hide(turnWords, phrases) {
  let fit = true;
  for (const p of phrases) {
    const chars = typeof p === "string" ? [...p.trim()] : [];
    if (!chars.length) continue;
    const phrase = chars.slice(0, LONGEST).join("");
    if (chars.length > LONGEST) fit = false;
    if (turnWords.size < MOST_HIDDEN || turnWords.has(phrase)) turnWords.add(phrase);
    else fit = false;
  }
  return fit;
}
