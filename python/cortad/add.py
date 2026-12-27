"""add: Deming in each Python service that calls a model, with nothing to place by hand, as js/add.mjs.
The package goes in pinned to this version with the service's own package manager, `import cortad.auto`
goes first in the file its server starts from, and .env.example names the key. Running it again changes
nothing. Node services belong to the npm package; this command hands them to it (see project.node_cli)."""

import os
import re

from .api import Stop
from .project import EXAMPLES, example_group, node_services_of, python_entries_of, python_install, python_manager_of, python_services_of, read, run, shown, venv_python, with_python_line, write
from .version import VERSION

ENV_LINES = "\n# Cortad Deming: copy the key from Cortad. Unset, nothing is captured or sent.\nCORTAD_API_KEY=\n"


def add(root, entry=None):
    """What was done in each Python service; a Node service this machine cannot reach is a stop of its own."""
    node, python = node_services_of(root), python_services_of(root)
    if not node and not python:
        raise Stop("noService")
    one = entry if len(node) + len(python) == 1 else None
    done = [{"dir": shown(root, d), "stop": Stop("needsNode", dir=shown(root, d))} for d in node]
    # One service whose server cannot be found does not stop the others; it is reported with its fix.
    for dir in python:
        try:
            done.append(_add_to_python(root, dir, one))
        except Stop as e:
            done.append({"dir": shown(root, dir), "stop": e})
    if all("stop" in d for d in done):
        raise done[0]["stop"]
    return done


def _add_to_python(root, dir, chosen):
    """The package with its own manager (or into its requirements and its virtual environment), and the
    line in each file its server starts from."""
    entries = [{"path": chosen, "how": "--entry"}] if chosen else python_entries_of(dir)
    if not entries:
        raise Stop("noEntry", dir=shown(root, dir))
    where = shown(root, dir)
    done = {"dir": where, "entry": ", ".join(re.sub(r"^\./", "", os.path.join(where, e["path"])) for e in entries), "how": entries[0]["how"], "python": True}
    spec = os.environ.get("CORTAD_PY_PACKAGE") or f"cortad=={VERSION}"
    command = python_install(python_manager_of(dir), spec, example_group(entries))
    if command:
        _install(command, dir)
        done["installed"] = " ".join(command)
    else:
        requirements = os.path.join(dir, "requirements.txt")
        text = read(requirements)
        if os.path.exists(requirements) and not re.search(r"^cortad\b", text, re.M):
            write(requirements, text.rstrip("\n") + f"\n{spec}\n")
        python = venv_python(dir)
        if python:
            _install([python, "-m", "pip", "install", "--quiet", spec], dir)
            done["installed"] = f"pip install {spec}"
        else:
            done["installLater"] = "requirements.txt" if os.path.exists(requirements) else spec
    for e in entries:
        file = os.path.join(dir, e["path"])
        after = with_python_line(read(file))
        if after is not None:
            write(file, after)
            done["edited"] = True
    done["env"] = _name_key(root, dir)
    return done


def _install(command, dir):
    ok, reason = run(command, dir)
    if not ok:
        raise Stop("installFailed", command=" ".join(command), reason=reason)


def _name_key(root, dir):
    """The project's own example env file, whatever it calls it."""
    for example in (os.path.join(at, name) for at in (dir, root) for name in EXAMPLES):
        if not os.path.exists(example):
            continue
        text = read(example)
        if re.search(r"^CORTAD_API_KEY=", text, re.M):
            return None
        write(example, text.rstrip("\n") + "\n" + ENV_LINES)
        return shown(root, example)
    return None
