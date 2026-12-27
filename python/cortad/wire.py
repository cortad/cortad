"""The way out of the app, as js/wire.mjs: bounded queues of finished records, serialized, gzipped and
posted by one daemon thread that no request waits for. Nothing here raises into the app. The thread
sleeps until something is queued, and a process ending on its own sends what is left first."""

import atexit
import gzip
import hashlib
import hmac
import logging
import os
import secrets
import threading
import time
import urllib.error
import urllib.request
from collections import deque

from .encode import encode
from .health import cleaner
from .pii import scrub
from .shapes import shape

_BATCH = 50
_MOST = 10_000
_IDLE_S = 1.0
_TIMEOUT_S = 5.0
_MOST_BACKOFF_S = 60.0
_ATTEMPTS = 5
_KINDS = ("turns", "signals")
_WIRE = 1
KEY_PREFIX = "ct_ing_"
_KEY_ID_LENGTH = len(KEY_PREFIX) + 8
_log = logging.getLogger("cortad")


def deliver(endpoint, credentials, payload, turns=None, clean=scrub):
    """One request as the runtime makes it: gzipped, with the headers credentials gives for its bytes.
    verify sends its sample through the same path. turns, when given, are already encoded."""
    head = encode(payload, clean if turns is not None else None)
    text = f'{head[:-1]},"turns":[{",".join(turns)}]}}' if turns is not None else head
    body = gzip.compress(text.encode("utf-8"))
    headers = {"content-type": "application/json", "content-encoding": "gzip", **credentials(body)}
    request = urllib.request.Request(endpoint, data=body, method="POST", headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=_TIMEOUT_S) as res:
            return res.status, res.headers, res.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def signer(key):
    """The API key never leaves the app. Each request carries the key's id, a time, a nonce used once
    and an HMAC over them and the body, keyed with the key's SHA-256, which is all Cortad stores."""
    verifier = hashlib.sha256(key.encode("utf-8")).hexdigest().encode("ascii")

    def credentials(body):
        timestamp = round(time.time() * 1000)
        nonce = secrets.token_hex(16)
        payload = f"v{_WIRE}.{timestamp}.{nonce}.{hashlib.sha256(body).hexdigest()}"
        signature = hmac.new(verifier, payload.encode("ascii"), hashlib.sha256).hexdigest()
        return {"x-cortad-key": key[:_KEY_ID_LENGTH], "x-cortad-timestamp": str(timestamp), "x-cortad-nonce": nonce, "x-cortad-signature": f"v{_WIRE}={signature}"}

    return credentials


def digester(key):
    """As js/wire.mjs digester: what the app's ids for a person and a conversation leave as, an HMAC keyed
    with the API key, of which Cortad keeps only the SHA-256, so no one there can test a guessed id (an
    email, a phone number) against it."""
    secret = key.encode("utf-8")

    def digest(kind, id):
        return None if id is None or id == "" else hmac.new(secret, f"cortad:{kind}:{id}".encode("utf-8"), hashlib.sha256).hexdigest()
    return digest


def bearer(token):
    return lambda body: {"authorization": f"Bearer {token}"}


def _digests(texts):
    """Words that let Cortad join a turn to its conversation, sent as digests only."""
    return [hashlib.sha256(t.encode("utf-8")).hexdigest()[:32] for t in texts]


class Wire:
    def __init__(self, endpoint, key, sdk, release, user_header=None, health=False):
        self.endpoint, self.key, self.sdk, self.release, self.user_header, self.health = endpoint, key, sdk, release, user_header, health
        self.sign = signer(key)
        self.digest = digester(key)
        self.queues = {k: deque() for k in _KINDS}
        self.dropped = 0
        self.refused = False
        self.failures = 0
        self.backoff = 0.0
        self._fresh()
        atexit.register(self.flush)
        if hasattr(os, "register_at_fork"):
            os.register_at_fork(after_in_child=self._forked)

    def _fresh(self):
        self.cond = threading.Condition()
        self.sending = threading.Lock()
        self.thread = None

    def _forked(self):
        # A forked worker starts empty: what the parent queued is the parent's to send.
        for q in self.queues.values():
            q.clear()
        self._fresh()

    def count(self):
        return sum(len(q) for q in self.queues.values())

    def push(self, kind, record):
        if self.refused:
            return
        with self.cond:
            q = self.queues[kind]
            q.append(record)
            while len(q) > _MOST:
                q.popleft()
                self.dropped += 1
            if self.thread is None:
                self.thread = threading.Thread(target=self._run, name="cortad", daemon=True)
                self.thread.start()
            n = self.count()
            if n == 1 or n >= _BATCH:
                self.cond.notify()

    def _run(self):
        while not self.refused:
            with self.cond:
                self.cond.wait_for(lambda: self.count() > 0)
                if not self.failures:
                    self.cond.wait_for(lambda: self.count() >= _BATCH, timeout=_IDLE_S)
            if self.failures:
                time.sleep(self.backoff)
            self.flush()

    def flush(self):
        """Sends everything waiting now; it never raises."""
        try:
            with self.sending:
                self._drain()
        except Exception:
            pass

    def _drain(self):
        while not self.refused:
            with self.cond:
                batch = {k: [q.popleft() for _ in range(min(_BATCH, len(q)))] for k, q in self.queues.items()}
            size = sum(len(v) for v in batch.values())
            if not size:
                return
            answer = self._post(batch)
            if answer == "sent":
                self.failures, self.backoff = 0, 0.0
                continue
            self.failures += 1
            if answer == "retry" and self.failures < _ATTEMPTS:
                with self.cond:
                    for k, items in batch.items():
                        self.queues[k].extendleft(reversed(items))
                self.backoff = max(self.backoff, min(_MOST_BACKOFF_S, 2.0 ** self.failures))
                return
            self.dropped += size
            self.failures = 0

    def _post(self, batch):
        dropped = self.dropped
        turns = []
        for t in batch["turns"]:
            try:
                encoded = t if isinstance(t, str) else _encoded(t, self.digest, self.health)
                if encoded is not None:
                    turns.append(encoded)
            except Exception:
                self.dropped += 1
            time.sleep(0)  # each turn is read, masked and encoded on its own, the app's threads let in between
        # A retry sends the turns as read the first time: a captured call's bytes are read once.
        batch["turns"][:] = turns
        if not turns and not batch["signals"]:
            return "sent"
        payload = {"sdk": self.sdk, "release": self.release, "dropped": dropped, "signals": batch["signals"]}
        try:
            status, headers, _ = deliver(self.endpoint, self.sign, payload, turns, cleaner(self.health))
        except Exception:
            return "retry"
        if 200 <= status < 300:
            self.dropped -= dropped
            return "sent"
        if status in (401, 403):
            self.refused = True
            _log.warning("cortad: the API key was refused, so Deming is off until the app restarts with a valid CORTAD_API_KEY.")
            return "drop"
        if status == 429 or status >= 500:
            try:
                wait = float(headers.get("retry-after") or 0)
            except ValueError:
                wait = 0
            if wait > 0:
                self.backoff = min(_MOST_BACKOFF_S, wait)
            return "retry"
        return "drop"


def _encoded(turn, digest, health=False):
    """None for a turn Cortad opened whose every call sent a body that read as no model's (a chat app's
    own /messages, a mail API's): it made no model call, and goes nowhere."""
    calls = getattr(turn, "calls", None) or []
    spoke = getattr(turn, "auto", False) and calls and all(getattr(c, "http", None) and c.http["sent"] for c in calls)
    s = shape(turn)
    if spoke and not s["calls"]:
        return None
    s["user"] = digest("user", getattr(turn, "user", None))
    s["conversation"] = digest("conversation", s.get("conversation"))
    gists = s.pop("gists", None)
    if gists is not None:
        s["links"] = _digests(gists["links"])
        s["answers"] = _digests(gists["answers"])
    if health:
        s["mask"] = "health"
    return encode(s, cleaner(health, getattr(turn, "hidden", None)))
