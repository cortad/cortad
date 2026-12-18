"""remove: everything add and describe left here, undone, as js/remove.mjs. The line comes out of each
file, the package comes out where nothing else uses it, the key leaves .env.example, the preview Cortad
holds is deleted, and .cortad goes. Lines the app wrote itself (deming.begin and the like) are named,
not touched. Node services belong to the npm package, which is what node_cli runs for them."""

import json
import os
import re
import shutil
import urllib.error
import urllib.request

from .api import DIR, Stop, read_session
from .files import allowed, list_files
from .project import EXAMPLES, node_services_of, python_group_of, python_manager_of, python_services_of, python_uninstall, read, run, shown, venv_python, write
from .version import VERSION

_OTHER = re.compile(r"\bdeming\.\w+\s*\(|from\s+[\"']cortad[\"']|require\(\s*[\"']cortad[\"']\s*\)|from\s+cortad\s+import")
_ENV_BLOCK = re.compile(r"\n*# Cortad Deming: copy the key from Cortad\. Unset, nothing is captured or sent\.\nCORTAD_API_KEY=[^\n]*\n?")
_INSTRUMENTATION = re.compile(r"instrumentation\.[cm]?[jt]s$")
_REGISTER_LINE = re.compile(
    r"""^\s*(?:import\s+["']cortad/register["'];?|require\(["']cortad/register["']\);?"""
    r"""|(?:if \(process\.env\.NEXT_RUNTIME === "nodejs"\) )?await import\("cortad/register"\);"""
    r"""|import\s+cortad\.auto\b.*|import \{ deming \} from "cortad";|const \{ deming \} = require\("cortad"\);"""
    r"""|(\w+) = deming\.lambda\(\1\);|module\.exports\.(\w+) = deming\.lambda\(module\.exports\.\2\);)\s*$"""
)
_EMPTY_REGISTER = re.compile(r"\s*export\s+async\s+function\s+register\s*\(\s*\)\s*\{\s*\}\s*")
_TIMEOUT_S = 30


def without_line(text):
    """The text without what add put in: the register line, and a Lambda handler's wrapping (its import,
    its reassignment, and the let its const became). Whether anything of the file is left to keep."""
    wrapped = re.findall(r"^(\w+) = deming\.lambda\(\1\);$", text, re.M)
    out = "\n".join(l for l in text.split("\n") if not _REGISTER_LINE.match(l))
    for name in wrapped:
        out = re.sub(rf"^export let {name}\b", f"export const {name}", out, flags=re.M)
    if wrapped or "deming.lambda(module.exports" in text:
        out = re.sub(r"\n+$", "\n", out)
    out = re.sub(r"\n{3,}", "\n\n", out)
    return out, bool(_EMPTY_REGISTER.fullmatch(out))


def remove(root):
    done = {"edited": [], "kept": [], "uninstalled": [], "node": [], "env": [], "deleted": False}
    try:
        session = read_session(root)
    except Stop:
        session = None
    for path in list_files(root):
        if not allowed(path) and not _INSTRUMENTATION.search(path):
            continue
        file = os.path.join(root, path)
        text = read(file)
        if "cortad/register" in text or re.search(r"import\s+cortad\.auto", text):
            text, empty = without_line(text)
            if empty:
                os.remove(file)
            else:
                write(file, text)
            done["edited"].append(path)
        if _OTHER.search(text):
            done["kept"].append(path)
    node, python = node_services_of(root), python_services_of(root)
    kept = lambda dir: any(os.path.join(root, p).startswith(dir) for p in done["kept"])
    done["node"] = [shown(root, d) for d in node if not kept(d) and _has_cortad(d)]
    done["uninstalled"] = [shown(root, d) for d in python if not kept(d) and _uninstall_python(d)]
    for example in dict.fromkeys(os.path.join(d, n) for d in [*node, *python, root] for n in EXAMPLES):
        text = read(example)
        if _ENV_BLOCK.search(text):
            write(example, _ENV_BLOCK.sub("\n", text, count=1))
            done["env"].append(shown(root, example))
    if session:
        done["deleted"] = _delete_preview(session)
    shutil.rmtree(os.path.join(root, DIR), ignore_errors=True)
    return done


def _has_cortad(dir):
    try:
        pkg = json.loads(read(os.path.join(dir, "package.json")))
    except ValueError:
        return False
    return isinstance(pkg, dict) and "cortad" in {**(pkg.get("dependencies") or {}), **(pkg.get("devDependencies") or {})}


def _uninstall_python(dir):
    """The package out of a Python service, the way it went in: its manager, or its requirements and
    virtual environment."""
    command = python_uninstall(python_manager_of(dir), python_group_of(dir))
    if command:
        return run(command, dir)[0]
    removed = False
    requirements = os.path.join(dir, "requirements.txt")
    if os.path.exists(requirements):
        text = read(requirements)
        left = "\n".join(l for l in text.split("\n") if not re.match(r"cortad\b", l.strip()))
        if left != text:
            write(requirements, left)
            removed = True
    python = venv_python(dir)
    return bool(python and run([python, "-m", "pip", "uninstall", "-y", "cortad"], dir)[0]) or removed


def _delete_preview(session):
    request = urllib.request.Request(f"{session['api']}/v1/setup/preview", method="DELETE", headers={"authorization": f"Bearer {session['session']}", "user-agent": f"cortad/{VERSION} python"})
    try:
        with urllib.request.urlopen(request, timeout=_TIMEOUT_S) as res:
            return (json.loads(res.read() or b"{}").get("deleted") or 0) > 0
    except (urllib.error.URLError, OSError, ValueError):
        return False
