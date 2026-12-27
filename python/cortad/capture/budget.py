"""The bytes model calls may hold in memory at once, waiting for the flush to read them, as
js/capture/budget.mjs. Past either limit a call keeps what it has and records that it was cut. App
threads keep and the wire's thread releases, so the count is taken under a lock; a reentrant one, since
a call the garbage collector frees gives its bytes back from wherever the collector runs."""

import os
import threading

MOST_CALL = 4 * 1024 * 1024
_MOST_HELD = 64 * 1024 * 1024
_held = 0
_lock = threading.RLock()


def room(h, n):
    global _held
    with _lock:
        if h.get("gone") or h["bytes"] + n > MOST_CALL or _held + n > _MOST_HELD:
            h["cut"] = True
            return False
        h["bytes"] += n
        _held += n
        return True


def release(call):
    global _held
    h, call.http = call.http, None
    if h is not None:
        with _lock:
            _held -= h["bytes"]
            h["gone"] = True


def _forked():
    # A forked worker holds none of its parent's calls, and no lock another thread held.
    global _held, _lock
    _held, _lock = 0, threading.RLock()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_forked)
