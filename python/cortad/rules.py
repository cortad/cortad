"""rules.json compiled once, the way js/rules.mjs compiles it."""

import json
import re
from pathlib import Path

from .lex import Lexer

_here = Path(__file__).resolve().parent
_path = _here / "rules.json"
if not _path.exists():
    _path = _here.parent.parent / "rules.json"
RULES = json.loads(_path.read_text(encoding="utf-8"))

_FLAGS = {"i": re.I, "m": re.M}


def compile_(src, flags=""):
    f = re.A
    for c in flags:
        f |= _FLAGS[c]
    return re.compile(src, f)


_P = RULES["prompts"]
LIMITS = RULES["limits"]
SKIP_DIRS = set(RULES["skip"]["dirs"])
SKIP_NAMES = compile_(RULES["skip"]["names"])
TESTS = compile_(RULES["skip"]["tests"])
# The project's own tooling and run output at its root: one-off scripts and reports, not the app's AI.
TOOLING = compile_(RULES["skip"]["tooling"])
CLIENTS = compile_(RULES["clients"])
MODELS = compile_(RULES["models"])
EVALS = compile_(RULES["evals"])
PROMPTS = {
    "aiPath": compile_(_P["aiPath"]),
    "file": compile_(_P["file"]),
    "named": compile_(_P["named"], "i"),
    "hint": compile_(_P["hint"], "i"),
    "strong": compile_(_P["strong"], "i"),
    "weak": compile_(_P["weak"], "i"),
    "min": {"named": _P["minNamed"], "strong": _P["minStrong"], "weak": _P["minWeak"], "count": _P["weakCount"]},
}
SECRETS = [{**s, "re": compile_(s["pattern"])} for s in RULES["secrets"]]
STACK = [{**s, "files_re": compile_(s["files"]), "re": compile_(s["pattern"], s.get("flags", ""))} for s in RULES["stack"]]

_family_of = {ext: name for name, f in RULES["families"].items() for ext in f["ext"]}
_families = {}


class Family:
    """A family's lexer and its anchors. A file is matched only against the rules whose needles it
    holds, as one pattern with each rule a group of its own: CPython's regex engine tries every
    alternative at every character, so the rules a file cannot match are left out before it runs.
    js/rules.mjs runs every rule, which is how the parity test proves the needles."""

    def __init__(self, name):
        spec = RULES["families"][name]
        self.name = name
        self.lex = Lexer(spec).lex
        self.rules = [] if name == "text" else [a for a in RULES["anchors"] if name in a.get("families", [name])]
        self._patterns = {}

    def anchors(self, text):
        """(rule, match) for each anchor in text, in order."""
        active = tuple(k for k, r in enumerate(self.rules) if any(n in text for n in r["needles"]))
        if not active:
            return
        pattern = self._patterns.get(active)
        if pattern is None:
            pattern = self._patterns[active] = compile_("|".join(f"({self.rules[k]['pattern']})" for k in active))
        for m in pattern.finditer(text):
            yield self.rules[active[m.lastindex - 1]], m


def family(ext):
    name = _family_of.get(ext)
    if name is None:
        return None
    if name not in _families:
        _families[name] = Family(name)
    return _families[name]
