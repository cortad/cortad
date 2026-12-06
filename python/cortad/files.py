"""The files describe may read, and their text. The same rules as js/files.mjs."""

import os
import stat
import subprocess

from .rules import LIMITS, SKIP_DIRS, SKIP_NAMES


def list_files(root):
    """The files git tracks or would track under root, in git's order; a walk outside git."""
    try:
        out = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                             cwd=root, capture_output=True, check=True).stdout.decode("utf-8", "replace")
        return list(dict.fromkeys(p for p in out.split("\0") if p))
    except (OSError, subprocess.CalledProcessError):
        return _walk(root, "")


def _walk(root, folder):
    try:
        names = sorted(os.listdir(os.path.join(root, folder)), key=lambda s: s.encode())
    except OSError:
        return []
    found = []
    for name in names:
        if name.startswith(".") or name in SKIP_DIRS:
            continue
        path = f"{folder}/{name}" if folder else name
        try:
            st = os.lstat(os.path.join(root, path))
        except OSError:
            continue
        if stat.S_ISDIR(st.st_mode):
            found += _walk(root, path)
        elif stat.S_ISREG(st.st_mode):
            found.append(path)
    return found


def allowed(path):
    """Never a dot file or folder, a vendored or built folder, a lockfile, a key or a minified bundle."""
    parts = path.split("/")
    if any(p.startswith(".") for p in parts):
        return False
    if any(p in SKIP_DIRS for p in parts[:-1]):
        return False
    return not SKIP_NAMES.search(parts[-1])


def ext_of(path):
    name = path[path.rfind("/") + 1:]
    dot = name.rfind(".")
    return name[dot + 1:].lower() if dot > 0 else ""


def read_text(root, path):
    """A file's text, or None for a link, a binary, invalid UTF-8, a file over the limit or a minified one."""
    full = os.path.join(root, path)
    try:
        st = os.lstat(full)
        if not stat.S_ISREG(st.st_mode) or st.st_size > LIMITS["fileBytes"]:
            return None
        with open(full, "rb") as f:
            data = f.read()
    except OSError:
        return None
    if b"\0" in data[:8192]:
        return None
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None
    text = text.replace("\r\n", "\n")
    if len(data) > 20000 and (text.count("\n") + 1) * 1000 < len(data):
        return None
    return text
