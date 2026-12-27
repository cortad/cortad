"""What the capture tests share: `import cortad.auto` first, as in an app's entry; the stand-in server
(test/serve.mjs) answering for Cortad and for every provider; and the turns it received. The key is set
after the import, as a .env loaded later would set it."""

import base64
import hashlib
import hmac
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))

import cortad.auto  # noqa: E402,F401

KEY = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx"
SERVER = subprocess.Popen(["node", str(ROOT / "test/serve.mjs")], stdout=subprocess.PIPE, text=True)
M = SERVER.stdout.readline().strip()
os.environ["CORTAD_URL"] = M
os.environ["CORTAD_API_KEY"] = KEY
# The header these apps' gateway sets to the person it signed in, which the app names to Cortad.
os.environ["CORTAD_USER_HEADER"] = "X-Forwarded-User"
CHAT = f"{M}/openai/v1/chat/completions"
ANSWER = "Your claim is open."

from cortad import deming  # noqa: E402


def stop():
    SERVER.terminate()
    SERVER.wait()
    SERVER.stdout.close()


def digest(user, kind="user"):
    """What the app's id for a person, or with kind "conversation" for a conversation, leaves as: an
    HMAC keyed with its API key."""
    return hmac.new(KEY.encode(), f"cortad:{kind}:{user}".encode(), hashlib.sha256).hexdigest()


def chat_id(id):
    return digest(id, "conversation")


def token(claims):
    """A bearer token claiming a person, unsigned: what a client sends, which names no one."""
    return f"Bearer {jwt(claims)}"


def jwt(claims):
    return ".".join(_b64(v) for v in ({"alg": "none"}, claims)) + ".sig"


def _b64(value):
    return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")


def chat(model, content, **extra):
    return {"model": model, "messages": [{"role": "system", "content": "You are the claims assistant."}, {"role": "user", "content": content}], **extra}


def said(c):
    """Who answered a call, and whether it was the stand-in's answer."""
    return (c["provider"], c["model"], ANSWER in json.dumps(c["output"]))


def post(url, body, headers=None):
    """A request to the app under test, through urllib, outside any turn."""
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={"content-type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req) as res:
            return res.read().decode()
    except urllib.error.HTTPError as e:
        with e:
            return e.read().decode()


def sent_turns():
    return [t for b in json.load(urllib.request.urlopen(f"{M}/__batches")) for t in (b["body"].get("turns") or [])]


def turns_after(run, wait=0.05):
    seen = {t["id"] for t in sent_turns()}
    run()
    time.sleep(wait)
    deming.flush()
    return [t for t in sent_turns() if t["id"] not in seen]


def until(check, most=5.0):
    """Waits for check() to hold, as a server on another thread finishes."""
    end = time.monotonic() + most
    while not check():
        if time.monotonic() > end:
            raise AssertionError("timed out")
        time.sleep(0.01)
