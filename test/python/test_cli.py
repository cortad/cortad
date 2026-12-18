"""add, remove and verify as an agent runs them: the Python CLI on copies of the fixtures, against the
local stand-in for Cortad (test/serve.mjs). Run as `python test/python/test_cli.py`."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))

from cortad import selftest  # noqa: E402
from cortad.api import Stop, write_private  # noqa: E402
from cortad.cli import site_of  # noqa: E402
from cortad.describe import describe  # noqa: E402
from cortad.project import with_python_line  # noqa: E402
from cortad.version import JS_VERSION, VERSION  # noqa: E402

SESSION = {"session": "ss_test", "expires": "2099-01-01T00:00:00Z"}


class Deleted(BaseHTTPRequestHandler):
    seen = []

    def do_DELETE(self):
        self.seen.append((self.path, self.headers.get("authorization")))
        body = b'{"deleted": 1}'
        self.send_response(200)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Cli(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = subprocess.Popen(["node", str(ROOT / "test/serve.mjs")], stdout=subprocess.PIPE, text=True)
        cls.origin = cls.server.stdout.readline().strip()
        cls.scratch = Path(tempfile.mkdtemp(prefix="cortad-cli-"))

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        cls.server.wait()
        cls.server.stdout.close()
        shutil.rmtree(cls.scratch, ignore_errors=True)

    def project(self, name):
        root = Path(tempfile.mkdtemp(dir=self.scratch))
        shutil.copytree(ROOT / "fixtures" / name, root, dirs_exist_ok=True)
        return root

    def describe(self, root, api=None):
        write_private(str(root), "deming.json", json.dumps(describe(str(root))["preview"]))
        write_private(str(root), "session.json", json.dumps({"api": api or f"{self.origin}/api", **SESSION}))

    def cortad(self, root, *args, path=None):
        env = {**os.environ, "PYTHONPATH": str(ROOT / "python"), "CORTAD_URL": self.origin}
        if path is not None:
            env["PATH"] = str(path)
        done = subprocess.run([sys.executable, "-m", "cortad", *args], cwd=root, env=env, capture_output=True, text=True, timeout=120)
        return done.returncode, done.stdout, done.stderr

    def tools(self, **scripts):
        """A folder to be PATH: each name an executable shell script with the body given."""
        folder = Path(tempfile.mkdtemp(dir=self.scratch))
        for name, body in scripts.items():
            (folder / name).write_text(f"#!/bin/sh\n{body}\n")
            (folder / name).chmod(0o755)
        return folder

    def venv(self, root, body):
        python = root / ".venv/bin/python"
        python.parent.mkdir(parents=True)
        python.write_text(f"#!/bin/sh\n{body}\n")
        python.chmod(0o755)

    def batches(self):
        with urllib.request.urlopen(f"{self.origin}/__batches") as res:
            return json.load(res)

    def test_fastapi_add_then_remove(self):
        root = self.project("fastapi-anthropic")
        (root / "app/main.py").write_text('"""The booking API."""\nfrom __future__ import annotations\nfrom fastapi import FastAPI\napp = FastAPI()\n')
        Deleted.seen.clear()
        gone = HTTPServer(("127.0.0.1", 0), Deleted)
        Thread(target=gone.serve_forever, daemon=True).start()
        self.describe(root, f"http://127.0.0.1:{gone.server_port}/api")

        code, out, err = self.cortad(root, "add")
        self.assertEqual(code, 0, err)
        self.assertIn("app/main.py", out)
        self.assertIn("cortad is named in requirements.txt", out)
        self.assertIn(f"cortad=={VERSION}\n", (root / "requirements.txt").read_text())
        self.assertEqual((root / "app/main.py").read_text().split("\n")[:3], ['"""The booking API."""', "from __future__ import annotations", "import cortad.auto  # noqa: F401  # isort: skip"])
        again = self.cortad(root, "add")
        self.assertIn("already in app/main.py", again[1])
        self.assertEqual((root / "requirements.txt").read_text().count("cortad"), 1)

        code, out, err = self.cortad(root, "remove")
        self.assertEqual(code, 0, err)
        self.assertIn("Took the register line out of app/main.py.", out)
        self.assertIn("Cortad deleted the project description.", out)
        self.assertEqual(Deleted.seen, [("/api/v1/setup/preview", "Bearer ss_test")])
        self.assertNotIn("cortad", (root / "requirements.txt").read_text())
        self.assertNotIn("cortad", (root / "app/main.py").read_text())
        self.assertFalse((root / ".cortad").exists())
        gone.shutdown()

    def test_node_service_goes_to_the_npm_package(self):
        root = self.project("express-openai")
        self.describe(root)
        npx = self.tools(npx='echo "npx $@"; exit 3')
        code, out, _ = self.cortad(root, "add", "--entry", "src/server.js", path=npx)
        self.assertEqual((code, out), (3, f"npx -y cortad@{JS_VERSION} add --entry src/server.js\n"))
        code, out, _ = self.cortad(root, "remove", path=npx)
        self.assertEqual((code, out), (3, f"npx -y cortad@{JS_VERSION} remove\n"))

    def test_node_service_without_npx_is_named(self):
        root = self.project("express-openai")
        self.describe(root)
        code, _, err = self.cortad(root, "add", path=self.tools())
        self.assertEqual(code, 1)
        self.assertIn("Node.js is not on this machine", err)
        self.assertNotIn("cortad/register", (root / "src/server.js").read_text())

    def test_a_librarys_example_app_takes_the_package_in_its_own_group(self):
        root = Path(tempfile.mkdtemp(dir=self.scratch))
        pyproject = '[tool.poetry]\nname = "assistant"\n\n[tool.poetry.dependencies]\npython = "^3.10"\n\n[tool.poetry.group.example.dependencies]\ndjango = "^5"\n'
        (root / "pyproject.toml").write_text(pyproject)
        (root / "assistant").mkdir()
        (root / "assistant/models.py").write_text('from openai import OpenAI\nclient = OpenAI()\ndef answer(q):\n    return client.chat.completions.create(model="gpt-4o", messages=[{"role": "user", "content": q}])\n')
        (root / "manage.py").write_text("")
        (root / "example/example").mkdir(parents=True)
        (root / "example/example/wsgi.py").write_text("from django.core.wsgi import get_wsgi_application\napplication = get_wsgi_application()\n")
        self.describe(root)
        said = root / "said"
        tools = self.tools(poetry=f'echo "$@" >> {said}', git="exit 0")
        code, _, err = self.cortad(root, "add", path=f"{tools}:/usr/bin:/bin")
        self.assertEqual(code, 0, err)
        self.assertRegex(said.read_text(), r"(?m)^add --group example cortad==")
        (root / "pyproject.toml").write_text(pyproject + f'cortad = "{VERSION}"\n')
        self.cortad(root, "remove", path=f"{tools}:/usr/bin:/bin")
        self.assertRegex(said.read_text(), r"(?m)^remove --group example cortad$")

    def test_python_line_goes_after_the_docstring_and_future_imports(self):
        line = "import cortad.auto  # noqa: F401  # isort: skip"
        cases = [
            ("import os\n", f"{line}\nimport os\n"),
            ("#!/usr/bin/env python\n# -*- coding: utf-8 -*-\nimport os\n", f"#!/usr/bin/env python\n# -*- coding: utf-8 -*-\n{line}\nimport os\n"),
            ('"""One line."""\nimport os\n', f'"""One line."""\n{line}\nimport os\n'),
            ('"""Many\nlines.\n"""\nimport os\n', f'"""Many\nlines.\n"""\n{line}\nimport os\n'),
            ('"""Doc."""\nfrom __future__ import annotations\nimport os\n', f'"""Doc."""\nfrom __future__ import annotations\n{line}\nimport os\n'),
            ("", f"{line}\n"),
        ]
        for before, after in cases:
            self.assertEqual(with_python_line(before), after, before)
        self.assertIsNone(with_python_line(f"import os\n{line}\n"))

    def test_replay_takes_the_apps_address_as_nodes_cli_does(self):
        cases = {
            "corrsy.example.com/chat": "https://corrsy.example.com",
            "http://App.Example.com:8080/x": "http://app.example.com:8080",
            "https://user:pw@app.example.com/p?q": "https://app.example.com",
            "bücher.example": "https://xn--bcher-kva.example",
        }
        for given, site in cases.items():
            self.assertEqual(site_of(given), site, given)
        for given in ("exa mple.com", "a|b.com", "localhost", "localhost:3000", "ftp://x.com", "[::1]"):
            with self.assertRaises(Stop, msg=given):
                site_of(given)

    def test_verify_runs_the_self_test_in_the_services_own_environment(self):
        root = Path(tempfile.mkdtemp(dir=self.scratch))
        (root / "requirements.txt").write_text("fastapi\n")
        (root / "app.py").write_text("import cortad.auto  # noqa: F401\n")
        self.venv(root, f'PYTHONPATH="{ROOT / "python"}" exec "{sys.executable}" "$@"')
        self.describe(root)
        before = len(self.batches())
        code, out, err = self.cortad(root, "verify")
        self.assertEqual(code, 0, err)
        expected = [name for name, module, _ in selftest.CLIENTS if selftest.installed(module)]
        self.assertIn(f"Captured in .: {', '.join(expected)}.", out)
        sent = [b for b in self.batches()[before:] if b["url"] == "/api/v1/setup/verify"]
        self.assertEqual(len(sent), 1)
        capture = sent[0]["body"]["turns"][0]["properties"]["capture"]
        self.assertEqual([(c["dir"], c["libraries"]) for c in capture], [(".", expected)])
        self.assertFalse((root / ".cortad/selftest.py").exists())

    def test_a_failed_self_test_sends_nothing(self):
        root = Path(tempfile.mkdtemp(dir=self.scratch))
        (root / "requirements.txt").write_text("fastapi\n")
        (root / "app.py").write_text("import cortad.auto  # noqa: F401\n")
        self.venv(root, f'unset PYTHONPATH; exec "{sys.executable}" "$@"')
        self.describe(root)
        before = len(self.batches())
        code, _, err = self.cortad(root, "verify")
        self.assertEqual(code, 1)
        self.assertIn("Capture did not work everywhere; nothing was sent.", err)
        self.assertIn(".: cortad is not installed here", err)
        self.assertEqual(len(self.batches()), before)

    def test_a_node_service_without_node_is_reported(self):
        root = Path(tempfile.mkdtemp(dir=self.scratch))
        (root / "package.json").write_text('{"name": "api"}')
        (root / "server.js").write_text('import "cortad/register";\n')
        self.describe(root)
        before = len(self.batches())
        code, _, err = self.cortad(root, "verify", path=self.tools())
        self.assertEqual(code, 1)
        self.assertIn(".: Node.js is not on this machine, so capture could not be tested here.", err)
        self.assertEqual(len(self.batches()), before)


if __name__ == "__main__":
    unittest.main()
