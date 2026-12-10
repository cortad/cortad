"""Secrets and personal identifiers, masked in every word a turn carries before it leaves the app: the
list in js/pii.mjs, in the same order, which Cortad's server applies again on receipt. The patterns are
JavaScript's text, read as JavaScript reads them, and test/parity.test.mjs keeps the two in step."""

import re

PII = [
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
]

# JavaScript's \b, \d and \w are ASCII, as re.ASCII makes them; its \s is Unicode's spaces, spelled out.
_SPACE = "\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"


def _as_python(pattern):
    out, inside, i = [], False, 0
    while i < len(pattern):
        pair = pattern[i:i + 2]
        if pair[0] == "\\":
            out.append((_SPACE if inside else f"[{_SPACE}]") if pair == "\\s" else pair)
            i += 2
            continue
        inside = (inside or pair[0] == "[") and pair[0] != "]"
        out.append(pair[0])
        i += 1
    return "".join(out)


_ANY = re.compile("|".join(f"({_as_python(p)})" for _, p in PII), re.ASCII)
_DATE = re.compile("[0-9]{2}-[0-9]{2}-[0-9]{4}")


# The one pattern a value under a kept name (an id, a name) still goes through: either can be an email
# address, and masking one leaves every other id as the evaluation needs it.
_EMAIL = re.compile(_as_python(next(p for label, p in PII if label == "email")), re.ASCII)


def emails(text):
    return _EMAIL.sub("[redacted:email]", text) if isinstance(text, str) and len(text) >= 7 else text


def scrub(text):
    if not isinstance(text, str) or len(text) < 7:
        return text
    return _ANY.sub(_masked, text)


def _masked(m):
    label = PII[m.lastindex - 1][0]
    # A card number is one only if its digits pass the Luhn check; an order number is left alone.
    if label == "card" and not _luhn(re.sub("[^0-9]", "", m.group())):
        return m.group()
    # A phone number that starts with 0 right after a digit and a "." is a decimal's fraction, and one that
    # opens with dd-mm-yyyy is a date and the hour after it; any other is masked, "Tel.0792004566" included.
    at = m.start()
    if label == "phone" and m.group()[0] == "0" and at >= 2 and m.string[at - 1] == "." and m.string[at - 2] in "0123456789":
        return m.group()
    if label == "phone" and _DATE.match(m.group()):
        return m.group()
    return f"[redacted:{label}]"


def _luhn(digits):
    total, double = 0, False
    for c in reversed(digits):
        v = ord(c) - 48
        if double:
            v = v * 2 - 9 if v > 4 else v * 2
        total += v
        double = not double
    return len(digits) >= 13 and total % 10 == 0
