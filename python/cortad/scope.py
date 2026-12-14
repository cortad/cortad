"""The turn a model call belongs to, as js/scope.mjs. A turn the app began itself wins; otherwise the
scope Cortad opened around the incoming request (or deming.run) takes the call. A call with neither
goes out on its own, and Cortad joins it to its conversation by what it says."""

import inspect
import os
import threading
import time
import uuid
import weakref
from types import SimpleNamespace

from .state import context, now, on

_MOST_SPANS = 200
_MOST_WAIT_S = 600.0
# Calls join a scope from the app's threads, and end on whichever thread read them last: joining,
# closing and ending are each decided once, under this lock.
_lock = threading.Lock()
# deming.hide adds to a turn's words from any thread; the turn queues a copy of them under this lock.
hidden_lock = threading.Lock()


def enter(turn):
    """Begins a turn in the caller's context, inside any scope already open there."""
    turn.parent = context.get()
    context.set(turn)


def current():
    store = context.get()
    if store is not None and not store.ended:
        return store
    parent = getattr(store, "parent", None)
    return parent if parent is not None and not parent.ended else None


def adopt(turn, call):
    """A model call joins its turn; the first one tells a scope whose request is already over to close.
    The call keeps its turn by a weak reference, so a turn dropped unsent frees its calls' bytes at once."""
    call.turn = weakref.ref(turn)
    with _lock:
        turn.calls.append(call)
        first = getattr(turn, "first", None)
        if first is not None:
            turn.first = None
    if first is not None:
        first()


def settled(call):
    """The call ended: its turn, if it was waiting on it, can go out."""
    turn = call.turn() if call.turn is not None else None
    settle = getattr(turn, "settle", None)
    if settle is not None:
        settle()


def alone(call):
    """A call with no turn: sent alone once it ends."""
    wire = on()
    if wire is not None:
        wire.push("turns", SimpleNamespace(id=str(uuid.uuid4()), auto=True, start=call.start, finish=call.end, calls=[call]))


class Scope:
    parent = None
    first = None
    hidden = None
    # () -> the user object the app's own auth left on the request, where its framework keeps one.
    verified = None

    def __init__(self, said=None):
        self.start = now()
        self.calls = []
        self.spans = None
        self.said = dict(said or {})
        self.ended = False
        self.closing = None

    def span(self, step):
        """An outbound request that was not a model call: its timing and status, never its body."""
        if not self.ended:
            if self.spans is None:
                self.spans = []
            if len(self.spans) < _MOST_SPANS:
                self.spans.append(step)

    def close(self, seen):
        """The request is over. The turn goes out once every call in it has ended too: an app can answer
        first and call a model after, and a stream can outlive the response it feeds. seen: what the
        request showed, or a function that reads it."""
        if callable(seen) and not all(c.end is not None for c in self.calls):
            seen = _read(seen)  # a turn left waiting keeps what the request showed, not the request
        with _lock:
            if self.ended or self.closing is not None:
                return
            self.closing = seen
            done = all(c.end is not None for c in self.calls)
        if done:
            self.end(seen)
        else:
            _waiting.add(self)

    def close_later(self, seen):
        """A request over before any model call: the first call to join closes it."""
        with _lock:
            if not self.calls:
                self.first = lambda: self.close(seen)
                return
        self.close(seen)

    def settle(self):
        """A call of this turn ended."""
        if self.closing is not None and not self.ended and all(c.end is not None for c in self.calls):
            self.end(self.closing)

    def end(self, seen=None):
        """seen: what the request itself shows (status, delivered answer, ids found in it). The app's own
        words from deming.context or run win over anything read from the request."""
        with _lock:
            if self.ended:
                return
            self.ended = True
        _waiting.discard(self)
        wire = on() if self.calls else None
        if wire is None:
            return
        seen = (_read(seen) if callable(seen) else seen) or {}
        said = self.said
        with hidden_lock:
            hidden = set(self.hidden) if self.hidden else None
        user = _pick(said.get("user"), seen.get("user"))
        conversation = _pick(said.get("conversation"), seen.get("conversation"))
        # The id is made here: most requests call no model and never need one.
        wire.push("turns", SimpleNamespace(
            id=str(uuid.uuid4()), auto=True, start=self.start, finish=now(), release=wire.release,
            user=user and user["value"], user_source=user and user["source"],
            conversation=conversation and conversation["value"], conversation_source=conversation and conversation["source"],
            properties=said.get("properties"), replay=said.get("replay"),
            visit=said["visit"] if said.get("visit") is not None else seen.get("visit"),
            status=seen.get("status"), aborted=seen.get("aborted") or None, error=seen.get("error"),
            delivered=seen.get("delivered"), calls=self.calls, spans=self.spans, body=seen.get("body"), hidden=hidden,
        ))


def _read(seen):
    try:
        return seen()
    except Exception:
        return {}


def _pick(app, seen):
    return {"value": str(app), "source": "app"} if app is not None and app != "" else seen


class _Waiting:
    """Turns whose request is over and whose calls are not: each goes out when its last call ends, or
    after ten minutes with the calls still open, as Node's timer sends it. One thread, started the first
    time a turn waits."""

    def __init__(self):
        self.due = {}  # in the order they began waiting, which is the order they fall due
        self.wake = threading.Condition()
        self.thread = None

    def add(self, scope):
        with self.wake:
            self.due[id(scope)] = (time.monotonic() + _MOST_WAIT_S, scope)
            if self.thread is None:
                thread = threading.Thread(target=self._run, name="cortad-turns", daemon=True)
                try:
                    thread.start()
                    self.thread = thread
                except RuntimeError:
                    pass  # no thread to be had now: the next turn to wait starts it
            self.wake.notify()

    def discard(self, scope):
        if self.due:
            with self.wake:
                self.due.pop(id(scope), None)

    def _run(self):
        while True:
            with self.wake:
                while not self.due:
                    self.wake.wait()
                key, (at, scope) = next(iter(self.due.items()))
                left = at - time.monotonic()
                if left > 0:
                    self.wake.wait(left)
                    continue
                del self.due[key]
            try:
                scope.end(scope.closing)
            except Exception:
                pass  # one turn that cannot go out never stops the others


_waiting = _Waiting()


def _forked():
    # A forked worker holds none of its parent's turns, no lock another thread held, and no thread.
    global _lock, _waiting
    _lock, _waiting = threading.Lock(), _Waiting()


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_forked)


def within(said, fn):
    """Runs fn inside a scope of its own: a queue job, a socket message. The turn goes out when fn
    returns, or, when fn gives back something to await, once that settles."""
    scope = Scope(said)
    token = context.set(scope)
    try:
        out = fn()
    except BaseException as e:
        scope.close({"error": e})
        raise
    finally:
        context.reset(token)
    if inspect.isawaitable(out):
        return _settled(scope, out)
    scope.close({})
    return out


async def _settled(scope, awaitable):
    token = context.set(scope)
    try:
        value = await awaitable
    except BaseException as e:
        scope.close({"error": e})
        raise
    finally:
        context.reset(token)
    scope.close({})
    return value
