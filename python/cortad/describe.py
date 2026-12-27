"""The preview of a project's AI. The same as js/describe.mjs and it must stay in step.

Reads only; sends and writes nothing.
"""

import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor

from .files import allowed, ext_of, list_files, read_text
from .masking import mask
from .rules import EVALS, LIMITS, RULES, STACK, TESTS, TOOLING, family
from .spans import analyse

KINDS = ["model", "prompt", "tool", "rule", "eval"]
GROUPS = ["frameworks", "ai", "tracing", "replay"]
BATCH = 64
README = re.compile(r"^readme(?:\.(?:md|markdown|rst|txt))?$", re.I | re.A)
_PARAGRAPHS = re.compile(r"\n[ \t]*\n")
_SPACES = re.compile(r"[ \t\n]+")
_NOT_PROSE = re.compile(r"^(?:#|<|!\[|\[!\[|---|```|\||>|=|\.\.)")
_LETTER = re.compile(r"[A-Za-z]")
_BLANK = re.compile(r"[ \t]*")
_PY_DESCRIPTION = re.compile(r'^description[ \t]*=[ \t]*"([^"\n]*)"', re.M)


def _bytes(s):
    return len(s.encode("utf-8"))


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def describe(root):
    paths = [p for p in list_files(root) if allowed(p)]
    entries, models = [], []
    ai_languages, counts = set(), {}
    stack = {g: set() for g in GROUPS}
    about = {"description": "", "python": "", "readme": ""}
    sites = {}

    def analysed(path):
        """Tests mock the AI rather than describe it, and the root's scripts and run reports are tooling
        around it; an eval is the exception."""
        return family(ext_of(path)) is not None and not ((TESTS.search(path) or TOOLING.search(path)) and not EVALS.search(path))

    def wanted(path):
        return analysed(path) or any(s["files_re"].search(path) for s in STACK) or README.search(path)

    with ThreadPoolExecutor(max_workers=16) as pool:
        for i in range(0, len(paths), BATCH):
            batch = paths[i:i + BATCH]
            texts = list(pool.map(lambda p: read_text(root, p) if wanted(p) else None, batch))
            for path, text in zip(batch, texts):
                if text is None:
                    continue
                for rule in STACK:
                    if rule["files_re"].search(path) and (not rule.get("source") or analysed(path)) and rule["re"].search(text):
                        stack[rule["group"]].add(rule["label"])
                if "/" not in path:
                    _about_from(path, text, about)
                if (analysed(path) and family(ext_of(path)).name != "data") or README.search(path) or path == "package.json":
                    _votes_from(path, text, sites)
                ext = ext_of(path)
                fam = family(ext) if analysed(path) else None
                if fam is None:
                    continue
                language = RULES["languages"].get(ext)
                if language:
                    counts[language] = counts.get(language, 0) + 1
                found = analyse(path, text, fam)
                if not found:
                    continue
                for model in found["models"]:
                    if model not in models:
                        models.append(model)
                if found["ai"] and language:
                    ai_languages.add(language)
                entries += _entries_of(path, text, found["spans"])

    left = _fit(entries)
    if ai_languages:
        languages = list(ai_languages)
    else:
        languages = [lang for lang, _ in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:3]]
    about_text, about_found = mask("\n\n".join(dict.fromkeys(v for v in (about["description"], about["python"], about["readme"]) if v)))
    masked = [{"name": f["name"], "path": e["path"], "line": f["line"]} for e in entries for f in e["found"]]
    preview = {
        "version": 1,
        "rules": RULES["version"],
        "about": about_text,
        **_site_of(sites),
        "stack": {"languages": sorted(languages), **{g: sorted(stack[g]) for g in GROUPS}},
        "entries": [{"id": f"e{n + 1}", "kinds": e["kinds"], "path": e["path"], "lines": e["lines"], "text": e["text"]} for n, e in enumerate(entries)],
        "picked": {},
    }
    for e in preview["entries"]:
        preview["picked"][e["id"]] = digest(e["text"])
    masked = [{"name": f["name"], "path": "about", "line": f["line"] + 1} for f in about_found] + masked
    return {"preview": preview, "models": models, "masked": masked, "left": left, "files": len(paths)}


def _entries_of(path, text, spans):
    lines = text.split("\n")
    spans.sort(key=lambda s: (s[0], -s[1]))
    merged = []
    for start, end, kind in spans:
        if merged and start <= merged[-1]["end"] + 1:
            merged[-1]["end"] = max(merged[-1]["end"], end)
            merged[-1]["kinds"].add(kind)
        else:
            merged.append({"start": start, "end": end, "kinds": {kind}})
    out = []
    for m in merged:
        start = m["start"]
        stop = _capped(lines, start, m["end"])
        while stop > start and _BLANK.fullmatch(lines[stop - 1]):
            stop -= 1
        body, found = mask("\n".join(lines[start - 1:stop]))
        out.append({"kinds": [k for k in KINDS if k in m["kinds"]], "path": path, "lines": [start, stop], "text": body,
                    "found": [{"name": f["name"], "line": start + f["line"]} for f in found]})
    return out


def _capped(lines, start, end):
    size = 0
    for k in range(start, end + 1):
        size += _bytes(lines[k - 1]) + 1
        if size > LIMITS["entryBytes"] and k > start:
            return k - 1
    return end


def _fit(entries):
    """Keeps the preview under its limit by leaving out the largest entries, eval files first."""
    total = sum(_bytes(e["text"]) for e in entries)
    left = 0
    while total > LIMITS["previewBytes"]:
        evals = [e for e in entries if e["kinds"] == ["eval"]]
        largest = max(evals or entries, key=lambda e: _bytes(e["text"]))
        entries.remove(largest)
        total -= _bytes(largest["text"])
        left += 1
    return left


def _trim(s):
    return s.strip(" \t\r\n")


SITES = RULES["sites"]
IGNORE = set(SITES["ignore"])
SECOND = set(SITES["second"])
NEAR = re.compile(SITES["near"], re.I)
URLS = re.compile(r"https?://([A-Za-z0-9.-]+\.[A-Za-z]{2,})")


def _domain_of(host):
    labels = re.sub(r"^www\.", "", host.lower()).split(".")
    keep = 3 if len(labels) > 2 and len(labels[-1]) == 2 and labels[-2] in SECOND else 2
    domain = ".".join(labels[-keep:])
    return None if domain in IGNORE or any(domain.endswith(e) for e in SITES["ignoreEndings"]) else domain


def _votes_from(path, text, sites):
    """The product's own site, for the company it belongs to: the domain the code and README name, counted
    higher near CORS, origin and site-address settings and for each of its own hosts, leaving out
    hosting, providers, registries, placeholders and data files. The homepage field counts for more."""
    def vote(host, n):
        d = _domain_of(host)
        if not d:
            return
        s = sites.setdefault(d, {"votes": 0, "hosts": set()})
        s["votes"] += n
        s["hosts"].add(re.sub(r"^www\.", "", host.lower()))
    near = 0
    for line in text.split("\n"):
        near = SITES["nearLines"] if NEAR.search(line) else max(0, near - 1)
        for m in URLS.finditer(line):
            vote(m.group(1), SITES["nearWeight"] if near else 1)
    if path == "package.json":
        try:
            home = json.loads(text).get("homepage")
        except (ValueError, AttributeError):
            home = None
        if isinstance(home, str):
            for m in URLS.finditer(home):
                vote(m.group(1), SITES["homepageWeight"])


def _site_of(sites):
    def score(item):
        return item[1]["votes"] + SITES["hostWeight"] * (len(item[1]["hosts"]) - 1)
    ranked = sorted(sites.items(), key=lambda kv: (-score(kv), kv[0]))
    return {"site": ranked[0][0]} if ranked and score(ranked[0]) >= SITES["least"] else {}


def _about_from(path, text, about):
    if path == "package.json":
        try:
            d = json.loads(text).get("description")
            if isinstance(d, str):
                about["description"] = _trim(d)
        except (ValueError, AttributeError):
            pass
    elif path == "pyproject.toml":
        m = _PY_DESCRIPTION.search(text)
        about["python"] = _trim(m.group(1)) if m else ""
    elif README.search(path):
        about["readme"] = _first_paragraph(text)


def _first_paragraph(text):
    for block in _PARAGRAPHS.split(text):
        t = _SPACES.sub(" ", block)
        t = t[1:] if t.startswith(" ") else t
        t = t[:-1] if t.endswith(" ") else t
        if not t or _NOT_PROSE.search(t):
            continue
        if len(_LETTER.findall(t)) < 40:
            continue
        return t[:600]
    return ""
