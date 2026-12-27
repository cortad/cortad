"""The parts of a project the setup commands touch, as js/python.mjs and the first half of
js/project.mjs servicesOf: each service that calls a model, how it installs packages, the files its
server starts from, and the one line that turns Deming on there."""

import json
import os
import re
import shutil
import subprocess

from .api import Stop
from .version import JS_VERSION

# isort: skip keeps it first through isort and Ruff, which would sort it among the app's imports.
PY_LINE = "import cortad.auto  # noqa: F401  # isort: skip"
PY_REGISTER = re.compile(r"^\s*import\s+cortad\.auto\b", re.M)
EXAMPLES = [".env.example", ".env.local.example", ".env.sample", ".env.template", "example.env", ".env.dist"]
MANIFESTS = ["pyproject.toml", "requirements.txt", "setup.py", "Pipfile"]
NODE_FILE = re.compile(r"\.[cm]?[jt]sx?$")
_APPS = re.compile(r"^\s*\w+\s*(?::\s*\w+\s*)?=\s*(?:fastapi\.)?(?:FastAPI|Starlette|Flask|Quart|Litestar|Sanic)\s*\(", re.M)
_DEEPEST = 3
_SKIP = {"node_modules", "venv", "env", "__pycache__", "site-packages", "tests", "test"}
_SERVERS = ["next", "express", "fastify", "hono", "@nestjs/core", "koa", "@remix-run/node", "@react-router/node", "nuxt", "@sveltejs/kit", "elysia", "@hapi/hapi", "restify", "@trpc/server"]
# A browser app (a bundler and a UI library, no server) is never a service to add Deming to.
_BUNDLERS = ["vite", "webpack", "react-scripts", "parcel", "@vitejs/plugin-react", "@angular/cli", "@sveltejs/vite-plugin-svelte"]
_COMMAND_S = 300
_NODE_CLI_S = 900


def read(path):
    """The file's text with its bytes kept as they are, or "" where there is none."""
    try:
        with open(path, encoding="utf-8", errors="surrogateescape", newline="") as f:
            return f.read()
    except OSError:
        return ""


def write(path, text):
    with open(path, "w", encoding="utf-8", errors="surrogateescape", newline="") as f:
        f.write(text)


def shown(root, path):
    return os.path.relpath(path, root).replace(os.sep, "/")


def _json(path):
    try:
        data = json.loads(read(path))
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def nearest(root, start, names):
    """The closest folder from start up to root that holds one of names."""
    folder = start
    while folder.startswith(root):
        if any(os.path.exists(os.path.join(folder, n)) for n in names):
            return folder
        if folder == root:
            break
        folder = os.path.dirname(folder)
    return None


def _model_paths(root):
    entries = _json(os.path.join(root, ".cortad", "deming.json")).get("entries")
    return [e.get("path") or "" for e in entries if isinstance(e, dict) and "model" in (e.get("kinds") or [])] if isinstance(entries, list) else []


def _browser_only(dir):
    pkg = _json(os.path.join(dir, "package.json"))
    deps = {**(pkg.get("dependencies") or {}), **(pkg.get("devDependencies") or {})}
    return any(d in deps for d in _BUNDLERS) and not any(d in deps for d in _SERVERS)


def node_services_of(root):
    """The packages that own a JS or TS model call; the root's package when the preview names no model
    calls at all."""
    paths = _model_paths(root)
    near = [d for d in dict.fromkeys(nearest(root, os.path.dirname(os.path.join(root, p)), ["package.json"]) for p in paths if NODE_FILE.search(p)) if d and not _browser_only(d)]
    if near:
        return near
    return [root] if not paths and os.path.exists(os.path.join(root, "package.json")) else []


def python_services_of(root):
    found = (nearest(root, os.path.dirname(os.path.join(root, p)), MANIFESTS) for p in _model_paths(root) if p.endswith(".py"))
    return [d for d in dict.fromkeys(found) if d]


def python_manager_of(dir):
    """uv, poetry and pipenv by their lock files; pip with requirements.txt otherwise."""
    if os.path.exists(os.path.join(dir, "uv.lock")):
        return "uv"
    if os.path.exists(os.path.join(dir, "poetry.lock")) or re.search(r"^\[tool\.poetry\]", read(os.path.join(dir, "pyproject.toml")), re.M):
        return "poetry"
    return "pipenv" if os.path.exists(os.path.join(dir, "Pipfile")) else "pip"


def python_install(manager, spec, group=None):
    g = ["--group", group] if group else []
    return {"uv": ["uv", "add", *g, spec], "poetry": ["poetry", "add", *g, spec], "pipenv": ["pipenv", "install", *(["--dev"] if group else []), spec]}.get(manager)


def python_uninstall(manager, group=None):
    g = ["--group", group] if group else []
    return {"uv": ["uv", "remove", *g, "cortad"], "poetry": ["poetry", "remove", *g, "cortad"], "pipenv": ["pipenv", "uninstall", "cortad"]}.get(manager)


_EXAMPLE = re.compile(r"(?:examples?|demos?|samples?)\Z")


def example_group(entries):
    """A library's example app (its server under example/, demo/ or sample/ beside the library's own
    manifest) takes the package in that folder's dependency group, never in what the library ships with."""
    tops = {e["path"].split("/")[0] if "/" in e["path"] else "" for e in entries}
    top = next(iter(tops)) if len(tops) == 1 else ""
    return top if _EXAMPLE.match(top) else None


def python_group_of(dir):
    """The dependency group cortad sits in, read back from pyproject.toml, so remove takes it from there."""
    text = read(os.path.join(dir, "pyproject.toml"))
    poetry = re.search(r"^\[tool\.poetry\.group\.([\w-]+)\.dependencies\]\n(?:(?!\[)[^\n]*\n)*?cortad\s*=", text, re.M)
    if poetry:
        return poetry.group(1)
    groups = re.search(r"^\[dependency-groups\]\n(.*?)(?=^\[|\Z)", text, re.M | re.S)
    found = re.search(r"^([\w-]+)\s*=\s*\[[^\]]*[\"']cortad(?![\w-])", groups.group(1) if groups else "", re.M)
    return found.group(1) if found else None


def venv_python(dir):
    """The interpreter of the service's own virtual environment, where there is one."""
    for env in (".venv", "venv", "env"):
        for binary in ("bin/python", "Scripts/python.exe"):
            path = os.path.join(dir, env, binary)
            if os.path.exists(path):
                return path
    return None


def python_entries_of(dir):
    """The files a Python server starts from: Django's wsgi.py and asgi.py, else the module that builds
    the app (FastAPI, Starlette, Flask and their kin), else the usual names."""
    if os.path.exists(os.path.join(dir, "manage.py")):
        found = [p for p in _files(dir) if re.search(r"(?:^|/)(?:wsgi|asgi)\.py$", p)]
        if found:
            return [{"path": p, "how": "Django's wsgi.py and asgi.py"} for p in found]
    app = next((p for p in _files(dir) if _APPS.search(read(os.path.join(dir, p)))), None)
    if app:
        return [{"path": app, "how": "the module that builds the app"}]
    usual = next((p for p in ("main.py", "app.py", "server.py", "app/main.py", "src/main.py") if os.path.exists(os.path.join(dir, p))), None)
    return [{"path": usual, "how": "the usual file name"}] if usual else []


def _files(dir, depth=0, base=None):
    base = base or dir
    try:
        entries = sorted(os.scandir(dir), key=lambda e: e.name)
    except OSError:
        return []
    found = []
    for e in entries:
        if e.name.startswith(".") or e.name in _SKIP:
            continue
        if e.is_dir(follow_symlinks=False):
            found += _files(e.path, depth + 1, base) if depth < _DEEPEST else []
        elif e.name.endswith(".py"):
            found.append(shown(base, e.path))
    return sorted(found, key=lambda p: (p.count("/"), p))


def with_python_line(text):
    """The text with `import cortad.auto` after the module's docstring and any __future__ import, which
    must stay first; None when it is there already."""
    if PY_REGISTER.search(text):
        return None
    lines = text.split("\n")
    at = 1 if re.match(r"\s*#!", lines[0]) else 0
    while at < len(lines) and re.match(r"\s*#.*coding[:=]", lines[at]):
        at += 1
    doc = re.match(r"\s*[rRuU]?(\"\"\"|''')", lines[at]) if at < len(lines) else None
    if doc:
        quote = doc[1]
        if quote in lines[at][lines[at].index(quote) + 3:]:
            at += 1
        else:
            at += 1
            while at < len(lines) and quote not in lines[at]:
                at += 1
            at += 1
    for i in range(at, len(lines)):
        if re.match(r"\s*from\s+__future__\s+import\b", lines[i]):
            at = i + 1
    lines.insert(at, PY_LINE)
    return "\n".join(lines)


def run(command, cwd):
    """(ok, reason): the last lines of what a command said when it did not succeed."""
    try:
        done = subprocess.run(command, cwd=cwd, capture_output=True, text=True, errors="replace", timeout=_COMMAND_S)
    except subprocess.TimeoutExpired:
        return False, "timed out"
    except OSError as e:
        return False, e.strerror or type(e).__name__
    if done.returncode == 0:
        return True, ""
    return False, " ".join((done.stderr or done.stdout).strip().split("\n")[-3:])


def node_cli(root, command, args):
    """The npm release's command, run here for a project's Node services: its exit code, or None where
    npx is not on this machine."""
    npx = shutil.which("npx")
    if not npx:
        return None
    try:
        return subprocess.run([npx, "-y", f"cortad@{JS_VERSION}", command, *args], cwd=root, timeout=_NODE_CLI_S).returncode
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Stop("installFailed", command=f"npx -y cortad@{JS_VERSION} {command}", reason=getattr(e, "strerror", None) or "timed out") from None
