"""Values shaped like secrets, masked. The same as js/masking.mjs."""

from .rules import SECRETS

MASK = "[masked]"


def _random(value):
    return len(set(value)) >= 10 and any(c.isascii() and c.isdigit() for c in value) and any(c.isascii() and c.isalpha() for c in value)


def mask(text):
    """Every value shaped like a secret, replaced by [masked] and as many line breaks as it had, so a
    line number still points at the same line. found: each one's kind and 0-based line."""
    found = []
    for s in SECRETS:
        def hide(m, s=s):
            groups = m.groups()
            group = s.get("group")
            before = "".join(groups[:group - 1]) if group else ""
            secret = groups[group - 1] if group else m.group(0)
            if s.get("random") and not _random(secret):
                return m.group(0)
            found.append({"name": s["name"], "line": m.string.count("\n", 0, m.start() + len(before))})
            hidden = MASK + "\n" * secret.count("\n")
            return before + hidden + "".join(groups[group:]) if group else hidden
        text = s["re"].sub(hide, text)
    return text, found
