"""What CORTAD_MASK=health masks on top of pii.py: js/health.mjs's list, written the same way and read as
JavaScript reads it. test/parity.test.mjs keeps the two in step, and test/fixtures/health.json holds the
texts every runtime must mask alike."""

import re

from .pii import emails, scrub

_UPPER = "A-Z\\u00C0-\\u00D6\\u00D8-\\u00DE"
_LETTER = "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F'\\u2019-"
_LOWER = "a-z\\u00DF-\\u00F6\\u00F8-\\u00FF"
_WORD = f"[{_UPPER}](?:\\.|[{_LETTER}]*)"
_CAPITALIZED = f"{_WORD}(?:[ \\t]{{1,8}}{_WORD}){{0,3}}"
_NAME = f"(?:{_CAPITALIZED}|[{_LOWER}][{_LETTER}]*(?:[ \\t]{{1,8}}[{_LOWER}][{_LETTER}]*)?)"
_MONTH = "(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\\.?"
_DAY = "\\d{1,2}(?:st|nd|rd|th)?"
_OVER_89 = "(?:9\\d|1[0-4]\\d)"

HEALTH = [
    ["url", "()(\\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\\.)[^ \\t\\r\\n\"'<>]{0,2048}[^ \\t\\r\\n\"'<>.,;:!?)\\]])"],
    ["id", "(\\b(?:MRN|NHS|NPI|VIN|[Mm]edical[ \\t]{1,8}[Rr]ecord|[Mm]ember|[Pp]olicy|[Aa]ccount|[Aa]cct|[Ll]icen[cs]e|[Pp]atient|[Cc]laim|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \\t]{1,8}[Pp]lan|[Cc]ertificate|[Ss]erial|[Pp]late)(?:[ \\t]{0,8}(?:ID|Id|id|[Nn]o\\.?|[Nn]umber|#))?[ \\t]{0,8}[:#=]?[ \\t]{0,8})(\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\\d[A-Za-z0-9-]{1,40})"],
    ["id", "()(\\b[A-Za-z]{0,3}\\d{6,}\\b)"],
    ["date", "()(\\b(?:\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}(?:T\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2}))\\b)"],
    ["date", f"()(\\b(?:{_MONTH}[ \\t]{{1,8}}{_DAY}(?:,?[ \\t]{{1,8}}\\d{{4}})?|{_DAY}[ \\t]{{1,8}}(?:of[ \\t]{{1,8}})?{_MONTH}(?:,?[ \\t]{{1,8}}\\d{{4}})?|{_MONTH},?[ \\t]{{1,8}}\\d{{4}})\\b)"],
    ["age", f"()(\\b{_OVER_89}[ \\t-]{{0,8}}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{{0,8}}[Oo]ld)?\\b)"],
    ["age", f"(\\b[Aa]ged?[ \\t]{{0,8}}:?[ \\t]{{0,8}})({_OVER_89}\\b)"],
    ["address", "()(\\b\\d{1,6}[A-Za-z]?[ \\t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \\t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\\b\\.?)"],
    ["address", "(\\b(?:(?:ZIP|[Zz]ip)(?:[ \\t]?[Cc]ode)?|[Pp]ost(?:al)?[ \\t]?[Cc]ode)[ \\t]{0,8}:?[ \\t]{0,8})(\\d{5}(?:-\\d{4})?\\b|[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]?\\d[A-Z]{2}\\b)"],
    ["address", "()(\\b[A-Z]{2}[ \\t]{1,8}\\d{5}(?:-\\d{4})?\\b|\\b[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]\\d[A-Z]{2}\\b)"],
    ["name", f"(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{{1,8}})({_CAPITALIZED})"],
    ["name", f"(\\b(?:[Mm]y[ \\t]{{1,8}}name[ \\t]{{1,8}}is|[Mm]y[ \\t]{{1,8}}name's|[Nn]ame[ \\t]{{1,8}}is|[Cc]all[ \\t]{{1,8}}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{{0,8}}[Nn]ame[ \\t]{{0,8}}[:=]|[Pp]atient[ \\t]{{0,8}}[:=]|[Ss]urname[ \\t]{{0,8}}[:=]?)[ \\t]{{0,8}})({_NAME})"],
    ["name", f"(\\b(?:I[ \\t]{{1,8}}am|I'm|I\\u2019m|[Tt]his[ \\t]{{1,8}}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{{1,8}}you)[ \\t]{{0,8}},?[ \\t]{{1,8}})({_CAPITALIZED})"],
]

_KEYS = [
    ("name", r"(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)"),
    ("date", r"(?:dob|dateofbirth|birthdate|birthday)"),
    ("address", r"(?:address(?:line\d?)?|streetaddress|street|city|town|zip|zipcode|postalcode|postcode)"),
    ("id", r"(?:mrn|medicalrecordnumber|nhsnumber|memberid|policynumber|insuranceid)"),
]
_KEYS = [(label, re.compile(p, re.ASCII)) for label, p in _KEYS]


def keyed(key):
    """The label a value under this key is masked whole as, or None: js/health.mjs's keyed."""
    if not isinstance(key, str) or len(key) > 40:
        return None
    plain = re.sub("[ _-]", "", key).lower()
    return next((label for label, pattern in _KEYS if pattern.fullmatch(plain)), None)


_COMPILED = [(re.compile(p, re.ASCII), f"\\g<1>[redacted:{label}]") for label, p in HEALTH]
_KEYED_TEXT = re.compile(r'("([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t]*:[ \t]*")([^"\\\n]+)', re.ASCII)


def _keyed_value(m):
    label = keyed(m.group(2))
    return f"{m.group(1)}[redacted:{label}]" if label else m.group(0)


def health(text):
    if not isinstance(text, str) or len(text) < 2:
        return text
    text = _KEYED_TEXT.sub(_keyed_value, text)
    for pattern, to in _COMPILED:
        text = pattern.sub(to, text)
    return text


_MOST_HIDDEN = 100
_LONGEST = 200
# Only a Latin letter or a digit beside a match makes it part of a longer word: scripts written without
# spaces between words, Chinese say, are masked wherever the words stand.
_LATIN = re.compile("[A-Za-z0-9\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f]")


def hide(words, phrases):
    """Adds what deming.hide was given to a turn's set of hidden words, as js/health.mjs's hide."""
    for p in phrases:
        if not isinstance(p, str) or len(words) >= _MOST_HIDDEN:
            continue
        trimmed = p.strip()[:_LONGEST]
        if trimmed:
            words.add(trimmed)
    return words


def hidden(words):
    """The mask for the words an app hid on a turn: each whole phrase and each word of it, two letters or
    more, wherever it stands as a word, in any case."""
    if not words:
        return None
    every = set()
    for phrase in tuple(words):
        p = phrase.strip()
        if len(p) >= 2:
            every.add(p)
        every.update(w for w in p.split() if len(w) >= 2)
    if not every:
        return None
    pattern = re.compile("|".join(re.escape(w) for w in sorted(every, key=len, reverse=True)), re.IGNORECASE)

    def masked(m):
        text, start, end = m.string, m.start(), m.end()
        joined = (start > 0 and _LATIN.match(text[start - 1])) or (end < len(text) and _LATIN.match(text[end]))
        return m.group(0) if joined else "[redacted:hidden]"

    return lambda text: pattern.sub(masked, text) if isinstance(text, str) else text


def _whole(key):
    """With health on, the mask for everything under a key keyed names, numbers too, or None."""
    label = keyed(key)
    if label is None:
        return None

    def whole(text):
        return f"[redacted:{label}]" if text != "" else text
    whole.whole = True
    return whole


def cleaner(on, words=None):
    """The mask for one turn's strings, as js/health.mjs's cleaner and encode.py take it."""
    hide_words = hidden(words)
    if not on and not hide_words:
        return scrub

    def clean(text):
        out = health(scrub(text)) if on else scrub(text)
        return hide_words(out) if hide_words else out

    if hide_words:
        clean.kept = lambda text: hide_words(emails(text))
    if on:
        clean.under = _whole
    return clean
