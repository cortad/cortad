"""One linear pass over a file: where its strings and comments are and which brackets pair up.

The same pass as js/lex.mjs and it must stay in step. Scanning jumps between the characters that
matter with a regular expression, so long runs of ordinary text cost nothing in Python.
"""

import re

OPEN = "([{"
CLOSE = ")]}"
WORD = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_")
KEYWORDS = frozenset(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await"])
REGEX_AFTER = "(,=:[!&|?{};+-*%<>~^"
# How far down the stack a closing bracket looks for its opener before it is taken as stray.
REACH = 8

_TEMPLATE = re.compile(r"[\\`]|\$\{")
_HOLE = re.compile(r"[`'\"{}]")
_REGEX_BODY = re.compile(r"[\n\\\[\]/]")
_BR = re.compile(r"b?r")
_line_pats = {}
_close_pats = {}


def _class_of(chars):
    seen = []
    for c in chars:
        if c not in seen:
            seen.append(c)
    return "[" + "".join("\\" + c if c in "]\\^-[" else c for c in seen) + "]"


class Lexer:
    def __init__(self, fam):
        self.fam = fam
        starts = list(OPEN) + list(CLOSE) + [q[0] for q in fam.get("quotes", [])] + [t[0] for t in fam.get("line", [])]
        starts += [o[0] for o, _ in fam.get("block", [])] + (["<"] if fam.get("heredoc") else []) + (["/"] if fam.get("regex") else [])
        self.special = re.compile(_class_of(starts))
        self.char = re.compile(r"'(?:\\[^\n][^'\n]{0,8}|[^\\'\n])'")
        if fam.get("heredoc") == "rb":
            self.heredoc = re.compile(r"<<[~-](['\"]?)([A-Z_][A-Z0-9_]*)\1")
        else:
            self.heredoc = re.compile(r"<<<[ \t]*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")

    def lex(self, text):
        """strings: (start, end, contentStart, contentEnd); comments: (start, end); pairs: open -> close."""
        fam = self.fam
        n = len(text)
        strings, comments, pairs, stack = [], [], {}, []
        lines = fam.get("line") or []
        blocks = fam.get("block") or []
        quotes = fam.get("quotes") or []
        firsts = {q[0] for q in quotes}
        attr = fam.get("attr")
        skip = None
        i = 0
        while True:
            m = self.special.search(text, i)
            if not m:
                break
            i = m.start()
            if skip and i >= skip[0]:
                i, skip = skip[1], None
                continue
            c = text[i]
            if any(text.startswith(t, i) for t in lines) and not (attr and text.startswith(attr, i)):
                nl = text.find("\n", i)
                end = n if nl < 0 else nl
                comments.append((i, end))
                i = end
                continue
            block = next((b for b in blocks if text.startswith(b[0], i)), None)
            if block:
                close = text.find(block[1], i + len(block[0]))
                end = n if close < 0 else close + len(block[1])
                comments.append((i, end))
                i = end
                continue
            if c in firsts:
                s = self.string(text, i)
                if s:
                    strings.append(s)
                    i = s[1]
                else:
                    i += 1
                continue
            if c == "<" and fam.get("heredoc"):
                h = self.here(text, i)
                if h:
                    strings.append(h[0])
                    skip = (h[0][2], h[0][1])
                    i = h[1]
                else:
                    i += 1
                continue
            if c == "/" and fam.get("regex"):
                e = _regex_end(text, i)
                i = i + 1 if e is None else e
                continue
            if c in OPEN:
                stack.append(i)
            elif c in CLOSE:
                want = OPEN[CLOSE.index(c)]
                for k in range(len(stack) - 1, max(0, len(stack) - REACH) - 1, -1):
                    if text[stack[k]] == want:
                        pairs[stack[k]] = i
                        del stack[k:]
                        break
            i += 1
        return strings, comments, pairs

    def string(self, text, i):
        """The string opening at i, or None when the quote there opens none."""
        fam = self.fam
        q = next(t for t in fam["quotes"] if text.startswith(t, i))
        if q == "'" and fam.get("chars"):
            m = self.char.match(text, i)
            return (i, m.end(), i + 1, m.end() - 1) if m else None
        frm = i + len(q)
        rawhash = fam.get("rawhash")
        if rawhash is not None and q == '"':
            h = i
            while h > 0 and text[h - 1] == "#":
                h -= 1
            w = h
            while w > 0 and text[w - 1] in WORD:
                w -= 1
            word = text[w:h]
            if (_BR.fullmatch(word) is not None) if rawhash == "r" else (h < i and word == ""):
                close = '"' + "#" * (i - h)
                at = text.find(close, frm)
                return None if at < 0 else (w, at + len(close), frm, at)
        w = i
        while w > 0 and text[w - 1] in WORD:
            w -= 1
        word = text[w:i]
        if q == "`":
            end = _template(text, i) if fam.get("template") else _close_at(text, "`", frm, False)
            return None if end < 0 else (i, end, frm, end - 1)
        prefixes = fam.get("prefixes")
        if word and not (prefixes and len(word) <= 3 and all(ch in prefixes for ch in word)):
            return None
        p = w
        while fam.get("verbatim") and p > 0 and text[p - 1] in "@$":
            p -= 1
        verbatim = "@" in text[p:w]
        if len(q) == 3:
            end = _close_at(text, q, frm, True)
        elif verbatim:
            end = _verbatim_end(text, frm)
        else:
            end = _line_string(text, q, frm, fam.get("multiline"))
        return None if end < 0 else (p, end, frm, end - len(q))

    def here(self, text, i):
        """A heredoc's body is the string; the rest of the line that opens it is code."""
        m = self.heredoc.match(text, i)
        if not m:
            return None
        ident = m.group(2)
        body = text.find("\n", i) + 1
        if body == 0:
            return None
        at = body
        while at < len(text):
            nl = text.find("\n", at)
            line_end = len(text) if nl < 0 else nl
            trimmed = text[at:line_end].strip(" \t")
            rest = trimmed[len(ident):len(ident) + 1]
            if (trimmed == ident) if self.fam.get("heredoc") == "rb" else (trimmed.startswith(ident) and not (rest and rest in WORD)):
                return (i, line_end, body, at), i + len(m.group(0))
            if nl < 0:
                break
            at = nl + 1
        return None


def _close_at(text, q, frm, escapes):
    if not escapes:
        at = text.find(q, frm)
        return -1 if at < 0 else at + len(q)
    pat = _close_pats.get(q) or _close_pats.setdefault(q, re.compile(r"\\|" + re.escape(q)))
    j = frm
    while True:
        m = pat.search(text, j)
        if not m:
            return -1
        if m.group(0) == "\\":
            j = m.start() + 2
            continue
        return m.end()


def _line_string(text, q, frm, multiline):
    pat = _line_pats.get(q) or _line_pats.setdefault(q, re.compile("[\\\\\n" + re.escape(q) + "]"))
    j = frm
    while True:
        m = pat.search(text, j)
        if not m:
            return -1
        k = m.start()
        c = m.group(0)
        if c == "\\":
            j = k + 2
            continue
        if c == q:
            return k + 1
        if not multiline:
            return -1
        j = k + 1


def _verbatim_end(text, frm):
    j = frm
    while True:
        at = text.find('"', j)
        if at < 0:
            return -1
        if text.startswith('"', at + 1):
            j = at + 2
            continue
        return at + 1


def _template(text, i):
    """A JavaScript template and its ${} holes, which may hold strings and templates of their own."""
    j = i + 1
    while True:
        m = _TEMPLATE.search(text, j)
        if not m:
            return -1
        k = m.start()
        c = m.group(0)
        if c == "\\":
            j = k + 2
            continue
        if c == "`":
            return k + 1
        e = _hole(text, k + 2)
        if e < 0:
            return -1
        j = e


def _hole(text, frm):
    depth = 1
    j = frm
    while True:
        m = _HOLE.search(text, j)
        if not m:
            return -1
        k = m.start()
        c = m.group(0)
        if c == "`":
            e = _template(text, k)
            if e < 0:
                return -1
            j = e
            continue
        if c in "'\"":
            e = _line_string(text, c, k + 1, False)
            j = e if e > 0 else k + 1
            continue
        if c == "{":
            depth += 1
        else:
            depth -= 1
            if depth == 0:
                return k + 1
        j = k + 1


def _regex_end(text, i):
    p = i - 1
    while p >= 0 and text[p] in " \t\r\n":
        p -= 1
    if p >= 0 and text[p] not in REGEX_AFTER:
        w = p
        while w >= 0 and text[w] in WORD:
            w -= 1
        if text[w + 1:p + 1] not in KEYWORDS:
            return None
    in_class = False
    j = i + 1
    while True:
        m = _REGEX_BODY.search(text, j)
        if not m:
            return None
        k = m.start()
        c = m.group(0)
        if c == "\n":
            return None
        if c == "\\":
            j = k + 2
            continue
        if c == "[":
            in_class = True
        elif c == "]":
            in_class = False
        elif not in_class:
            e = k + 1
            while e < len(text) and "a" <= text[e] <= "z":
                e += 1
            return e
        j = k + 1
