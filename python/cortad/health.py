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

_SUFFIX = "(?:[ \\t]{0,8}(?:ID|Id|id|[Nn]o\\.?|[Nn]umber|#))?[ \\t]{0,8}[:#=]?[ \\t]{0,8}"
_NUMBERED = "[ \\t]{0,8}(?:ID|[Nn]o\\.?|[Nn]umber|#)"
_NUMBER = "\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\\d[A-Za-z0-9-]{1,40}"
_PLATE = "\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}[ -]?\\d[A-Za-z0-9-]{1,40}"
_DIALED = "\\+?\\(?\\d[\\d \\t().-]{5,24}\\d"
_SCRUBBED = "\\(?\\[redacted:(?:phone|card|ssn|iban)\\]"
_MEDIA = "/[A-Za-z0-9.+-]{1,40};base64,[A-Za-z0-9+/=_:\\[\\]-]*"
_MBI = "AC-HJKMNP-RT-Y"
_HEX = "[0-9A-Fa-f]{1,4}"


def _cued(cues, value=f"{_SCRUBBED}|{_NUMBER}"):
    return f"(\\b(?:{cues}){_SUFFIX})({value})"


HEALTH = [
    ["url", "()(\\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\\.)[^ \\t\\r\\n\"'<>]{0,2048}[^ \\t\\r\\n\"'<>.,;:!?)\\]])"],
    ["photo", f"()(\\bdata:(?:image|video){_MEDIA})"],
    ["biometric", f"()(\\bdata:audio{_MEDIA})"],
    ["biometric", "(\\b(?:[Ff]ingerprint|[Ff]ace[ \\t]?print|[Vv]oice[ \\t]?print|[Rr]etinal?[ \\t]{1,8}scan|[Ii]ris[ \\t]{1,8}scan|[Bb]iometric)(?:[ \\t]{1,8}(?:ID|[Tt]emplate|[Hh]ash|[Dd]ata))?[ \\t]{0,8}[:=][ \\t]{0,8})([^ \\t\\r\\n\"',;]{4,2048})"],
    ["fax", _cued("FAX|[Ff]ax", f"{_SCRUBBED}|{_DIALED}")],
    ["phone", _cued("PHONE|[Pp]hone|[Tt]elephone|TEL|[Tt]el\\.?|[Mm]obile|[Cc]ell[ \\t]?[Pp]hone|[Cc]ontact[ \\t]{1,8}[Nn]umber", _DIALED)],
    ["ssn", _cued("SSN|[Ss]ocial[ \\t]{1,8}[Ss]ecurity", "\\d{3}[ \\t-]?\\d{2}[ \\t-]?\\d{4}\\b")],
    ["mrn", _cued("MRN|NHS|[Mm]edical[ \\t]{1,8}[Rr]ecords?|[Pp]atient")],
    ["health-plan", _cued(f"[Mm]ember|[Pp]olicy|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \\t]{{1,8}}[Pp]lan|[Cc]laim|MBI|[Mm]edica(?:re|id){_NUMBERED}|[Gg]roup{_NUMBERED}")],
    ["health-plan", f"()(\\b[1-9][{_MBI}][{_MBI}0-9]\\d-?[{_MBI}][{_MBI}0-9]\\d-?[{_MBI}]{{2}}\\d{{2}}\\b)"],
    ["account", _cued("[Aa]ccount|[Aa]cct|[Ii]nvoice")],
    ["vehicle", _cued(f"VIN|[Vv]ehicle|[Ll]icen[cs]e[ \\t]{{1,8}}[Pp]late|[Pp]late|[Rr]egistration{_NUMBERED}", f"{_SCRUBBED}|{_PLATE}")],
    ["license", _cued("[Ll]icen[cs]e|[Cc]ertificate|[Pp]assport|DEA|NPI")],
    ["device", _cued("[Ss]erial|S/N|SN|[Dd]evice|UDI|IMEI")],
    ["device", "()(\\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\\b)"],
    ["ip", f"()(\\b(?:{_HEX}:){{7}}{_HEX}\\b|\\b(?:{_HEX}:){{1,7}}:{_HEX}(?::{_HEX}){{0,6}}\\b)"],
    ["id", _cued(f"ID|[Ii]dentifier|[Cc]ase{_NUMBERED}|[Rr]eference{_NUMBERED}|[Tt]ax{_NUMBERED}", _NUMBER)],
    ["id", "()(\\b[A-Za-z]{0,3}\\d{6,}\\b)"],
    ["vehicle", "()(\\b[A-HJ-NPR-Z0-9]{8}[0-9X][A-HJ-NPR-Z0-9]{2}\\d{6}\\b)"],
    ["date", "()(\\b(?:\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}(?:T\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2}))\\b)"],
    ["date", f"()(\\b(?:{_MONTH}[ \\t]{{1,8}}{_DAY}(?:,?[ \\t]{{1,8}}\\d{{4}})?|{_DAY}[ \\t]{{1,8}}(?:of[ \\t]{{1,8}})?{_MONTH}(?:,?[ \\t]{{1,8}}\\d{{4}})?|{_MONTH},?[ \\t]{{1,8}}\\d{{4}})\\b)"],
    ["date", "(\\b(?:[Aa]dmitted|[Dd]ischarged|[Dd]ied|[Bb]orn|DOB|[Dd]ate[ \\t]{1,8}of[ \\t]{1,8}(?:[Bb]irth|[Dd]eath|[Aa]dmission|[Dd]ischarge|[Ss]ervice))(?:[ \\t]{1,8}on)?[ \\t]{0,8}:?[ \\t]{0,8})(\\d{1,2}[/-]\\d{1,2}\\b)"],
    ["age", f"()(\\b{_OVER_89}[ \\t-]{{0,8}}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{{0,8}}[Oo]ld)?\\b)"],
    ["age", f"(\\b[Aa]ged?[ \\t]{{0,8}}:?[ \\t]{{0,8}})({_OVER_89}\\b)"],
    ["address", "()(\\b\\d{1,6}[A-Za-z]?[ \\t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \\t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\\b\\.?)"],
    ["address", "(\\b(?:(?:ZIP|[Zz]ip)(?:[ \\t]?[Cc]ode)?|[Pp]ost(?:al)?[ \\t]?[Cc]ode)[ \\t]{0,8}:?[ \\t]{0,8})(\\d{5}(?:-\\d{4})?\\b|[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]?\\d[A-Z]{2}\\b)"],
    ["address", "()(\\b[A-Z]{2}[ \\t]{1,8}\\d{5}(?:-\\d{4})?\\b|\\b[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]\\d[A-Z]{2}\\b)"],
    ["address", f"(\\b(?:[Cc]ity|[Tt]own|[Cc]ounty|[Pp]recinct)[ \\t]{{0,8}}[:=][ \\t]{{0,8}}|\\b(?:[Ll]ives?|[Ll]iving|[Rr]esides?|[Rr]esiding)[ \\t]{{1,8}}in[ \\t]{{1,8}})({_CAPITALIZED})"],
    ["address", f"()(\\b(?:{_WORD}[ \\t]{{1,8}}){{1,3}}(?:County|Parish|Borough)\\b)"],
    ["name", f"(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{{1,8}})({_CAPITALIZED})"],
    ["name", f"(\\b(?:[Mm]y[ \\t]{{1,8}}name[ \\t]{{1,8}}is|[Mm]y[ \\t]{{1,8}}name's|[Nn]ame[ \\t]{{1,8}}is|[Cc]all[ \\t]{{1,8}}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{{0,8}}[Nn]ame[ \\t]{{0,8}}[:=]|[Pp]atient[ \\t]{{0,8}}[:=]|[Ss]urname[ \\t]{{0,8}}[:=]?)[ \\t]{{0,8}})({_NAME})"],
    ["name", f"(\\b(?:I[ \\t]{{1,8}}am|I'm|I\\u2019m|[Tt]his[ \\t]{{1,8}}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{{1,8}}you)[ \\t]{{0,8}},?[ \\t]{{1,8}})({_CAPITALIZED})"],
]

_KEYS = [
    ("name", r"(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)"),
    ("date", r"(?:dob|dod|dateofbirth|birthdate|birthday|dateofdeath|deathdate|admissiondate|admitdate|dischargedate)"),
    ("address", r"(?:(?:home|mailing|street)?address(?:line\d?)?|street|city|town|county|precinct|zip|zipcode|postalcode|postcode|latitude|longitude|lat|lng|lon|geo|geolocation|coordinates)"),
    ("phone", r"(?:phone|phonenumber|telephone|tel|mobile|mobilenumber|cellphone)"),
    ("fax", r"(?:fax|faxnumber)"),
    ("email", r"(?:email|emailaddress)"),
    ("ssn", r"(?:ssn|socialsecuritynumber)"),
    ("mrn", r"(?:mrn|medicalrecordnumber|patientid|nhsnumber)"),
    ("health-plan", r"(?:memberid|membernumber|policynumber|policyid|insuranceid|insurancenumber|subscriberid|groupnumber|beneficiaryid|healthplanid|mbi|medicareid|medicaidid|claimnumber|claimid)"),
    ("account", r"(?:accountnumber|acctnumber|bankaccount|iban|cardnumber)"),
    ("license", r"(?:licen[cs]enumber|drivers?licen[cs]e|passport|passportnumber|certificatenumber|npi|dea)"),
    ("vehicle", r"(?:vin|licen[cs]eplate|plate|platenumber|vehicleid)"),
    ("device", r"(?:serial|serialnumber|deviceid|udi|imei|macaddress)"),
    ("ip", r"(?:ip|ipaddress)"),
    ("biometric", r"(?:fingerprint|voiceprint|faceprint|biometric|biometrics)"),
    ("photo", r"(?:photo|photograph|picture|avatar|headshot|selfie|portrait|profilephoto|profilepicture)"),
    ("id", r"(?:username|nationalid|governmentid|taxid)"),
]
_KEYS = [(label, re.compile(p, re.ASCII)) for label, p in _KEYS]


def keyed(key):
    """The label a value under this key is masked whole as, or None: js/health.mjs's keyed."""
    if not isinstance(key, str) or len(key) > 40:
        return None
    plain = re.sub("[ _-]", "", key).lower()
    return next((label for label, pattern in _KEYS if pattern.fullmatch(plain)), None)


_COMPILED = [(re.compile(p, re.ASCII), f"\\g<1>[redacted:{label}]") for label, p in HEALTH]


def health(text):
    if not isinstance(text, str) or len(text) < 2:
        return text
    text = _keyed_text(text)
    for pattern, to in _COMPILED:
        text = pattern.sub(to, text)
    return text


_KEY = re.compile(r'"([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t\r\n]*:[ \t\r\n]*', re.ASCII)
_LEFT = frozenset(("", '""', "null", "true", "false"))
_ENDS = frozenset(",}] \t\r\n")


def _keyed_text(text):
    """JSON written out as text: the value under a key keyed names goes whole, as js/health.mjs's keyedText."""
    out = []
    start = 0
    m = _KEY.search(text)
    while m:
        label = keyed(m.group(1))
        at = m.end()
        end = _value_end(text, at) if label else at
        if text[at:end] in _LEFT:
            m = _KEY.search(text, at)
            continue
        out.append(f'{text[start:at]}"[redacted:{label}]"')
        start = end
        m = _KEY.search(text, end)
    return "".join(out) + text[start:] if out else text


def _value_end(text, at):
    opening = text[at:at + 1]
    if opening == '"':
        i = at + 1
        while i < len(text):
            if text[i] == "\\":
                i += 1
            elif text[i] == '"':
                return i + 1
            i += 1
        return len(text)
    if opening in ("{", "["):
        depth = 0
        i = at
        while i < len(text):
            c = text[i]
            if c == '"':
                i = _value_end(text, i) - 1
            elif c in "{[":
                depth += 1
            elif c in "}]":
                depth -= 1
                if depth == 0:
                    return i + 1
            i += 1
        return len(text)
    i = at
    while i < len(text) and text[i] not in _ENDS:
        i += 1
    return i


_MOST_HIDDEN = 100
_LONGEST = 200
# Only a Latin letter or a digit beside a match makes it part of a longer word: scripts written without
# spaces between words, Chinese say, are masked wherever the words stand.
_LATIN = "A-Za-z0-9\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F"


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
    alternatives = "|".join(re.escape(w) for w in sorted(every, key=len, reverse=True))
    pattern = re.compile(f"(?<![{_LATIN}])(?:{alternatives})(?![{_LATIN}])", re.IGNORECASE)
    return lambda text: pattern.sub("[redacted:hidden]", text) if isinstance(text, str) else text


def _whole(key, outer=None):
    """With health on, the mask for everything under a key keyed names, numbers and kept names too, or None.
    A keyed key further down gives its own label."""
    label = keyed(key) or outer
    if label is None:
        return None

    def whole(text):
        return f"[redacted:{label}]" if text != "" else text
    whole.whole = True
    whole.kept = whole
    whole.under = lambda inner: _whole(inner, label)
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
