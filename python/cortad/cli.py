"""The cortad command, as js/cli.mjs: describe, send and verify, printing the same words."""

import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

from .add import add
from .api import Stop, api_of, open_session, post, read_session, write_private
from .describe import KINDS, describe
from .health import health_mask
from .history import preview_history, send_history
from .project import node_cli, node_services_of
from .remove import remove
from .send import send
from .verify import verify
from .version import VERSION

_here = Path(__file__).resolve().parent
_words_path = _here / "words.json"
if not _words_path.exists():
    _words_path = _here.parent.parent / "words.json"
WORDS = json.loads(_words_path.read_text(encoding="utf-8"))
# The next command at this same version: a bare `uvx cortad` can run an older copy uvx kept.
RUN = f"uvx cortad@{VERSION}"
_CODE = re.compile(r"[A-Z2-9]{8}")
# The WHATWG URL standard's forbidden domain code points.
_FORBIDDEN_HOST = re.compile(r"[\x00-\x20#%/:<>?@\[\\\]^|\x7f]")


def say(template, **vars):
    return re.sub(r"\{(\w+)\}", lambda m: str(vars[m[1]]) if m[1] in vars else RUN if m[1] == "run" else m[0], template)


def out(line=""):
    sys.stdout.write(f"{line}\n")


def table(rows):
    w = max(len(k) for k, _ in rows) + 2
    for k, v in rows:
        out(f"  {k.ljust(w)}{v}")


def listed(items, most=4):
    shown = ", ".join(items[:most])
    return shown + (f", {say(WORDS['describe']['more'], n=len(items) - most)}" if len(items) > most else "")


def run_describe(root, code):
    if code is not None:
        code = code.strip().upper()
        if not _CODE.fullmatch(code):
            raise Stop("code")
        open_session(root, api_of(os.environ.get("CORTAD_URL")), code)
    else:
        try:
            read_session(root)
        except Stop:
            raise Stop("code") from None
    found = describe(root)
    write_private(root, "deming.json", json.dumps(found["preview"], indent=2, ensure_ascii=False) + "\n")
    print_describe(found)


def print_describe(found):
    W, preview = WORDS["describe"], found["preview"]
    out(W["head"])
    out()
    rows = []
    if found["models"]:
        rows.append((W["models"], listed(found["models"], 6)))
    for kind in KINDS:
        where = [f"{e['path']}:{e['lines'][0]}-{e['lines'][1]}" for e in preview["entries"] if kind in e["kinds"]]
        if where:
            rows.append((W["kinds"][kind], listed(where)))
    s = preview["stack"]
    stack = list(dict.fromkeys([WORDS["languages"].get(l, l) for l in s["languages"]] + s["frameworks"] + s["ai"] + s["tracing"] + s["replay"]))
    if stack:
        rows.append((W["stack"], ", ".join(stack)))
    masked = found["masked"]
    if masked:
        rows.append((W["masked"], say(W["maskedOne"] if len(masked) == 1 else W["maskedMany"], n=len(masked), where=f"{masked[0]['path']}:{masked[0]['line']}")))
    if rows:
        table(rows)
    if found["left"]:
        out()
        out(say(W["left"], n=found["left"]))
    out()
    if not preview["entries"]:
        out(say(W["empty"]))
        out(f"  {W['example']}")
        return
    out(W["edit"])
    out()
    out(say(W["next"]))


def run_send(root, args):
    site = args[args.index("--site") + 1] if "--site" in args and args.index("--site") + 1 < len(args) else "" if "--site" in args else None
    answer = send(root, site)
    out(WORDS["send"]["head"])
    if answer.get("next"):
        out()
        out(say(WORDS["send"]["next"], next=answer["next"]))


def run_add(root, args):
    """Node services are the npm package's; where npx is here it adds to every service, the Python ones too."""
    if node_services_of(root):
        code = node_cli(root, "add", args)
        if code is not None:
            return code
    W = WORDS["add"]
    at = args.index("--entry") if "--entry" in args else -1
    for d in add(root, args[at + 1] if 0 <= at < len(args) - 1 else None):
        if "stop" in d:
            out(say(WORDS["errors"].get(d["stop"].key, d["stop"].key), **d["stop"].vars))
            continue
        if d.get("installed"):
            out(say(W["installed"], dir=d["dir"], command=d["installed"]))
        if d.get("installLater"):
            out(say(W["installLater"], **d))
        out(say(W["edited"] if d.get("edited") else W["already"], **d))
        if d.get("env"):
            out(say(W["env"], **d))
    out()
    out(say(W["next"]))


def run_remove(root):
    if node_services_of(root):
        code = node_cli(root, "remove", [])
        if code is not None:
            return code
    W = WORDS["remove"]
    d = remove(root)
    for key in ("edited", "uninstalled", "node", "env", "kept"):
        if d[key]:
            names = ", ".join(d[key])
            out(say(W[key], files=names, dirs=names))
    out(say(W["deleted"] if d["deleted"] else W["notDeleted"]))
    out(W["done"])


def run_verify(root):
    W = WORDS["verify"]
    found = verify(root)
    out(W["found"])
    for l in found["lines"][:8]:
        out(f"  {l['path']}:{l['line']}  {l['what']}")
    for c in found["capture"]:
        out(say(W["capture"], dir=c["dir"], libraries=", ".join(c["libraries"]), delivered=W["yes"] if c["delivered"] else W["no"]))
    if found["unwrapped"]:
        out()
        out(say(W["unwrapped"]))
        for c in found["unwrapped"][:8]:
            out(f"  {c['path']}:{c['line']}  {c['what']}")
    out()
    out(W["verified"])
    out(W["finish"])
    out()
    identified = any(l["what"] == "deming.identify" for l in found["lines"])
    out(W["recommendReplay" if identified else "recommend"].replace("{identify}", '   from cortad import deming\n   deming.identify(user.id, {"plan": user.plan})').replace("{run}", RUN))


def _one_line(text, most=100):
    t = " ".join(text.split())
    return f"{t[:most - 3]}..." if len(t) > most else t


def run_history(root, args):
    """The app's past conversations from the agent's export on stdin. --preview reads them and sends
    nothing."""
    W = WORDS["history"]

    def count(key, n):
        return say(W[f"{key}{'One' if n == 1 else 'Many'}"], n=n)

    health = health_mask(os.environ.get("CORTAD_MASK"))
    if "--preview" in args:
        p = preview_history(sys.stdin, health)
        if not p["conversations"]:
            raise Stop("historyEmpty")
        out(say(W["preview"], messages=count("message", p["messages"]), conversations=count("conversation", p["conversations"]), **{"from": p["from"][:10], "to": p["to"][:10]}))
        out(W["sample"])
        for m in p["first"]["messages"][:6]:
            out(f"  {m['role'].ljust(10)}{_one_line(m['text'])}")
        if p["masked"]:
            out(count("masked", p["masked"]))
        if p["health"]:
            out(count("health", p["health"]))
        if p["skipped"]:
            out(count("skipped", p["skipped"]))
        out()
        out(W["previewNext"])
        return
    code = args[0].strip().upper() if args else ""
    if not _CODE.fullmatch(code):
        raise Stop("historyCode")
    key = os.environ.get("CORTAD_API_KEY") or ""
    if not key.startswith("ct_ing_"):
        raise Stop("historyKey")
    open_session(root, api_of(os.environ.get("CORTAD_URL")), code)
    r = send_history(sys.stdin, read_session(root), key, health)
    out(count("sent", r["taken"]))
    if r["already"]:
        out(count("already", r["already"]))
    if r["full"] or r["over"]:
        out(W["full"])
    if r["masked"]:
        out(count("masked", r["masked"]))
    if r["health"]:
        out(count("health", r["health"]))
    if r["skipped"]:
        out(count("skipped", r["skipped"]))


def run_replay(root, site):
    """The page tag for session replay, with a public key made for this account; given the app's
    address, the key answers that site alone."""
    if site is not None:
        site = site_of(site)
    session = read_session(root)
    answer = post(session["api"], "/v1/setup/replay", {"site": site} if site else {}, session["session"])
    out(answer["tag"])
    out(WORDS["replay"]["add"])


def site_of(given):
    """The app's address as the person wrote it, with https:// when they left it out. A host the WHATWG URL
    parser would refuse, as Node's CLI does, is refused here too."""
    url = urlsplit(given if re.match(r"[a-z][a-z0-9+.-]*://", given, re.I) else f"https://{given}")
    try:
        host, port = (url.hostname or "").encode("idna").decode("ascii"), url.port
    except (ValueError, UnicodeError):
        raise Stop("replaySite") from None
    if url.scheme not in ("http", "https") or "." not in host or _FORBIDDEN_HOST.search(host):
        raise Stop("replaySite")
    return f"{url.scheme}://{host}{f':{port}' if port else ''}"


def fail(e):
    E = WORDS["errors"]
    sys.stderr.write(f"{say(E.get(e.key, e.key), **e.vars)}\n")
    if e.key == "captureFailed":
        for f in e.vars["failed"]:
            sys.stderr.write(f"  {f['dir']}: {E.get(f['what'], f['what'])}{' (' + f['why'] + ')' if f.get('why') else ''}\n")
    if e.key == "secrets":
        for h in e.vars["held"]:
            sys.stderr.write(f"  {h['where']}  ({h['name']})\n")
        sys.stderr.write(f"{say(E['secretsFix'])}\n")
    return 1


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    command, rest = (args[0], args[1:]) if args else (None, [])
    root = os.getcwd()
    commands = {"describe": lambda: run_describe(root, rest[0] if rest else None), "send": lambda: run_send(root, rest), "add": lambda: run_add(root, rest), "verify": lambda: run_verify(root), "remove": lambda: run_remove(root), "replay": lambda: run_replay(root, rest[0] if rest else None), "send-history": lambda: run_history(root, rest)}
    if command in ("--version", "-v"):
        out(VERSION)
        return 0
    if command == "help" or "--help" in args or "-h" in args:
        out(say(WORDS["errors"]["usage"]))
        return 0
    if command not in commands:
        sys.stderr.write(f"{say(WORDS['errors']['usage'])}\n")
        return 2 if command else 0
    try:
        return commands[command]() or 0
    except Stop as e:
        return fail(e)


if __name__ == "__main__":
    sys.exit(main())
