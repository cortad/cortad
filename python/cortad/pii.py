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


def _alternation(kinds):
    return re.compile("|".join(f"({_as_python(p)})" for _, p in kinds), re.ASCII)


_ANY = _alternation(PII)
_AFTER_CARD = PII[[label for label, _ in PII].index("card") + 1:]
_AT_START = _alternation(_AFTER_CARD)
_SEPARATOR = re.compile("[ -]")
_DATE_HOUR = re.compile("[0-9]{2}-[0-9]{2}-[0-9]{4} [0-9]{1,2}")


# The one pattern a value under a kept name (an id, a name) still goes through: either can be an email
# address, and masking one leaves every other id as the evaluation needs it.
_EMAIL = re.compile(_as_python(next(p for label, p in PII if label == "email")), re.ASCII)


def emails(text):
    return _EMAIL.sub("[redacted:email]", text) if isinstance(text, str) and len(text) >= 7 else text


def scrub(text):
    if not isinstance(text, str) or len(text) < 7:
        return text
    out, last = [], 0
    for label, start, end in _spans(text):
        out.append(f"{text[last:start]}[redacted:{label}]")
        last = end
    out.append(text[last:])
    return "".join(out)


def _spans(text):
    """Each span to mask, in order, with overlapping spans joined under the first one's label."""
    open_ = None
    for label, start, end in _candidates(text):
        if open_ and start < open_[2]:
            open_[2] = max(open_[2], end)
            continue
        if open_:
            yield tuple(open_)
        open_ = [label, start, end]
    if open_:
        yield tuple(open_)


def _candidates(text):
    at = 0
    while m := _ANY.search(text, at):
        label = PII[m.lastindex - 1][0]
        at = m.end()
        # A card number is one only if its digits pass the Luhn check. A card candidate that fails the
        # Luhn check is not masked as a card. The kinds after card are tried at its start, and the scan
        # goes on from the first separator inside it, so a number at its start or inside it is still found,
        # as in 415-555-0100 1234, order 12345 123-45-6789 and on 05-12-2026 07 92 00 45 66. Spans that
        # overlap are masked as one, under the label of the first, so a date written right before a number
        # can be masked with it: on 05-12-2026 07 92 00 45 66 gives on [redacted:phone].
        if label == "card" and not _luhn(re.sub("[^0-9]", "", m.group())):
            first = _AT_START.match(text, m.start())
            if first:
                kind = _AFTER_CARD[first.lastindex - 1][0]
                if kind != "phone" or _phone(text, first.start(), first.end()):
                    yield kind, first.start(), first.end()
            separator = _SEPARATOR.search(text, m.start(), m.end())
            at = separator.start() if separator else m.end()
        elif label != "phone" or _phone(text, m.start(), m.end()):
            yield label, m.start(), m.end()


def _phone(text, start, end):
    # A phone number that starts with 0 right after a digit and a "." is a decimal's fraction, and one that
    # is exactly dd-mm-yyyy and an hour, followed by a ":", is a date and its time; any other is masked,
    # "Tel.0792004566" and 07-92-004566 included.
    if text[start] == "0" and start >= 2 and text[start - 1] == "." and text[start - 2] in "0123456789":
        return False
    return not (_DATE_HOUR.fullmatch(text, start, end) and text[end:end + 1] == ":")


def _luhn(digits):
    total, double = 0, False
    for c in reversed(digits):
        v = ord(c) - 48
        if double:
            v = v * 2 - 9 if v > 4 else v * 2
        total += v
        double = not double
    return len(digits) >= 13 and total % 10 == 0
