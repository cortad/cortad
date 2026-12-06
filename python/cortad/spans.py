"""The lines of one file worth Deming's reading. The same as js/spans.mjs and it must stay in step."""

import re

from .rules import EVALS, LIMITS, MODELS, PROMPTS

_CONTINUES = re.compile(r"(?:=|=>|\(|\bawait|\breturn)$", re.A)
_BLANK = re.compile(r"[ \t]*")
SIGNATURE_GAP = 3


def _indent(s):
    return len(s) - len(s.lstrip(" \t"))


def analyse(path, text, fam):
    """(start, end, kind) spans, 1-based and inclusive; the model ids its strings name; whether the
    file is part of the AI at all. None when the file holds nothing for Deming."""
    lines = text.split("\n")
    last = len(lines)
    is_eval = EVALS.search(path) is not None
    if fam.name == "text" or (fam.name == "data" and PROMPTS["file"].search(path)):
        if PROMPTS["file"].search(path):
            return {"spans": [[1, last, "prompt"]], "models": [], "ai": True}
        if is_eval:
            return {"spans": [[1, last, "eval"]], "models": [], "ai": True}
        return None
    if fam.name == "data" and len(text.encode("utf-8")) > LIMITS["dataBytes"]:
        return None
    hits = [{"rule": rule, "start": m.start() + (1 if m.group(0).startswith("\n") else 0), "end": m.end()} for rule, m in fam.anchors(text)]
    ai_path = PROMPTS["aiPath"].search(path) is not None
    if not hits and not ai_path and not is_eval and not PROMPTS["hint"].search(text):
        return None

    strings, comments, pairs = fam.lex(text)
    starts = [0]
    for line in lines:
        starts.append(starts[-1] + len(line) + 1)

    def line_of(offset):
        lo, hi = 0, last - 1
        while lo < hi:
            mid = (lo + hi + 1) >> 1
            if starts[mid] <= offset:
                lo = mid
            else:
                hi = mid - 1
        return lo + 1

    def within(ranges, offset, strict):
        lo, hi, at = 0, len(ranges) - 1, -1
        while lo <= hi:
            mid = (lo + hi) >> 1
            if ranges[mid][0] <= offset:
                at, lo = mid, mid + 1
            else:
                hi = mid - 1
        return at >= 0 and (ranges[at][0] < offset if strict else True) and offset < ranges[at][1]

    opens = []

    def enclosing(offset, chars):
        best = -1
        for open_, close in pairs.items():
            if open_ < offset < close and open_ > best and text[open_] in chars:
                best = open_
        return None if best < 0 else (best, pairs[best])

    def first_open_from(offset):
        if not opens:
            opens.extend(sorted(o for o in pairs if text[o] == "("))
        return next((o for o in opens if o >= offset), None)

    def statement_start(line):
        for _ in range(3):
            if line <= 1:
                break
            here = lines[line - 1].lstrip(" \t")
            prev = lines[line - 2].rstrip(" \t")
            if not (here.startswith(".") or here.startswith("?.") or _CONTINUES.search(prev)):
                break
            line -= 1
        return line

    def pair_span(open_, close, line):
        return [statement_start(min(line, line_of(open_))), line_of(close)]

    def span(kind, at, end):
        line = line_of(at)
        if kind in ("call", "list"):
            match = text[at:end]
            open_ = at + max(match.rfind("("), match.rfind("["), match.rfind("{"))
            close = None if open_ < at else pairs.get(open_)
            return [line, line] if close is None else pair_span(open_, close, line)
        if kind in ("object", "block"):
            pair = enclosing(at, "{")
            if pair and line_of(pair[1]) - line_of(pair[0]) < LIMITS["objectLines"]:
                return pair_span(pair[0], pair[1], line_of(pair[0]))
            if kind == "object":
                return [line, line]
            stop = line
            k = line + 1
            while k <= last and k - line < LIMITS["blockLines"]:
                if not _BLANK.fullmatch(lines[k - 1]):
                    if _indent(lines[k - 1]) <= _indent(lines[line - 1]):
                        break
                    stop = k
                k += 1
            return [line, stop]
        if kind == "call-or-line":
            pair = enclosing(at, "(")
            if pair and line_of(pair[1]) - line_of(pair[0]) < LIMITS["callLines"]:
                return pair_span(pair[0], pair[1], line_of(pair[0]))
            return [line, line]
        if kind == "decorator":
            open_ = first_open_from(starts[line]) if line < last else None
            if open_ is None or line_of(open_) > line + SIGNATURE_GAP:
                return [line, line]
            stop = line_of(pairs[open_])
            doc = next((s for s in strings if s[0] >= starts[stop - 1]), None)
            triple = doc is not None and text[doc[2] - 3:doc[2]] in ('"""', "'''")
            if triple and line_of(doc[0]) <= stop + 1:
                stop = line_of(doc[1] - 1)
            return [line, min(stop, line + LIMITS["decoratorLines"])]
        return [line, line]

    spans = []
    models = []
    ai = ai_path
    kept = [h for h in hits if not within(comments, h["start"], False) and (h["rule"].get("strings") or not within(strings, h["start"], True))]
    if any(h["rule"]["kind"] == "model" for h in kept):
        ai = True
    for s, e, cs, ce in strings:
        if ce - cs > 100:
            continue
        value = text[cs:ce]
        if not MODELS.fullmatch(value):
            continue
        ai = True
        if value not in models:
            models.append(value)
        kept.append({"rule": {"kind": "model", "span": "call-or-line"}, "start": s, "end": e})
    low = PROMPTS["min"]
    for s, e, cs, ce in strings:
        if ce - cs < low["named"]:
            continue
        content = text[cs:ce]
        length = len(content)
        named = PROMPTS["named"].search(text[starts[line_of(s) - 1]:s]) is not None
        strong = length >= low["strong"] and PROMPTS["strong"].search(content) is not None
        weak = length >= low["weak"] and len({m.group(0).lower() for m in PROMPTS["weak"].finditer(content)}) >= low["count"]
        if (named or strong or weak) if ai else (named and (strong or weak)):
            spans.append([statement_start(line_of(s)), line_of(e - 1), "prompt"])
    if spans:
        ai = True
    for h in kept:
        rule = h["rule"]
        if rule.get("emit") is False or (rule["kind"] != "model" and not ai):
            continue
        spans.append([*span(rule["span"], h["start"], h["end"]), rule["kind"]])
    if is_eval:
        spans.append([1, last, "eval"])
    return {"spans": spans, "models": models, "ai": ai} if spans or ai else None
