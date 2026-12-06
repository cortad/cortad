"""Deming in the app, as js/deming.mjs. Every call returns at once and never raises into the app: a turn
is a plain object filled by reference, and serializing and sending happen on the wire's own thread.
With no CORTAD_API_KEY, or with CORTAD_DISABLED=1, every call does nothing."""

import contextvars
import hashlib
import hmac
import logging
import os
import threading
import time
import uuid

from .hooks import hook
from .origin import cortad_api
from .version import VERSION
from .wire import KEY_PREFIX, Wire

_RELEASE = ("VERCEL_GIT_COMMIT_SHA", "RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA", "SOURCE_VERSION", "GITHUB_SHA", "K_REVISION")
_current = contextvars.ContextVar("cortad_turn", default=None)
_lock = threading.Lock()
_log = logging.getLogger("cortad")
_wire = None
_resolved = False


def _on():
    global _wire, _resolved
    if _resolved:
        return _wire
    with _lock:
        if not _resolved:
            env = os.environ
            key = env.get("CORTAD_API_KEY")
            if key and env.get("CORTAD_DISABLED", "").lower() not in ("1", "true", "yes"):
                api = cortad_api(env.get("CORTAD_URL"))
                if not key.startswith(KEY_PREFIX):
                    _log.warning("cortad: CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.")
                elif api:
                    release = next((env[k] for k in _RELEASE if env.get(k)), None)
                    _wire = Wire(f"{api}/v1/turns", key, f"cortad-python/{VERSION}", release)
                else:
                    _log.warning("cortad: CORTAD_URL is not Cortad, so Deming is off.")
            _resolved = True
    return _wire


# What identify said of each person, laid on their later turns under the properties begin sets, as
# js/deming.mjs TRAITS. ponytail: held in this process for the 10,000 people identified last.
_traits = {}
_traits_lock = threading.Lock()
_MOST_PEOPLE = 10_000


def _traits_of(user):
    return None if user is None or user == "" else _traits.get(str(user))


class Turn:
    def __init__(self, user=None, conversation=None, input=None, properties=None, replay=None, visit=None):
        self.id = str(uuid.uuid4())
        traits = _traits_of(user)
        if traits:
            properties = {**traits, **(properties or {})}
        self.user, self.conversation, self.input, self.properties, self.replay, self.visit = user, conversation, input, properties, replay, visit
        self.release = _wire.release if _wire else None
        self.start = time.time()
        self.finish = self.output = self.error = None
        self.calls = []
        self.ended = False

    def end(self, output=None):
        """The answer as the person received it, or the exception that ended the turn."""
        if self.ended:
            return
        self.ended = True
        self.finish = time.time()
        if isinstance(output, BaseException):
            self.error = output
        else:
            self.output = output
        _wire.push("turns", self)


class _Idle:
    def __init__(self):
        self.id = str(uuid.uuid4())

    def end(self, output=None):
        pass


class _Call:
    def __init__(self, provider, host, api, params):
        self.provider, self.host, self.api, self.params = provider, host, api, params
        self.result = self.chunks = self.first = self.end = self.error = None
        self.start = time.time()
        turn = _current.get()
        self.turn = turn if turn is not None and not turn.ended else None
        if self.turn is not None:
            self.turn.calls.append(self)

    def done(self, error=None):
        if self.end is not None:
            return
        self.end = time.time()
        if error is not None:
            self.error = error
        if self.turn is None:
            alone = Turn()
            alone.start, alone.finish, alone.calls, alone.ended = self.start, self.end, [self], True
            _wire.push("turns", alone)


def _track(provider, host, api, params):
    return _Call(provider, host, api, params) if _on() else None


_CARRIED = ("gen_ai.conversation.id", "user.id", "cortad.visit")


class _Ids:
    """A span processor that gives each span the conversation, person and visit of the span it starts
    under, as js/deming.mjs IDS: a batch exporter sends a long turn in parts, and the app's own span,
    where those ids are set, ends last."""

    def on_start(self, span, parent_context=None):
        from opentelemetry import trace  # the app's own; cortad depends on nothing

        given = getattr(trace.get_current_span(parent_context), "attributes", None)
        if not given:
            return
        have = span.attributes or {}
        for k in _CARRIED:
            if k in given and k not in have:
                span.set_attribute(k, given[k])

    def _on_ending(self, span):
        pass

    def on_end(self, span):
        pass

    def shutdown(self):
        pass

    def force_flush(self, timeout_millis=30000):
        return True


class _Deming:
    def begin(self, user=None, conversation=None, input=None, properties=None, replay=None, visit=None):
        if _on() is None:
            return _Idle()
        turn = Turn(user, conversation, input, properties, replay, visit)
        _current.set(turn)
        return turn

    def wrap(self, client):
        return hook(client, _track) if _on() else client

    def signal(self, turn_id, name, comment=None):
        wire = _on()
        if wire:
            wire.push("signals", {"turn": turn_id, "name": name, "comment": comment, "at": round(time.time() * 1000)})

    def identify(self, user, traits=None):
        if _on() is None or user is None or user == "" or not traits:
            return
        key = str(user)
        with _traits_lock:
            was = _traits.pop(key, {})
            _traits[key] = {**was, **traits}
            if len(_traits) > _MOST_PEOPLE:
                del _traits[next(iter(_traits))]

    def otlp(self):
        """Where the app's own OpenTelemetry exports to Cortad, as OTLPSpanExporter's arguments: the
        traces endpoint and a token derived from the API key that is worth traces alone, so the key
        never sits in an exporter's header. None while Deming is off."""
        wire = _on()
        if wire is None:
            return None
        verifier = hashlib.sha256(wire.key.encode("utf-8")).hexdigest().encode("ascii")
        key_id = wire.key[len(KEY_PREFIX):len(KEY_PREFIX) + 8]
        token = f"ct_trc_{key_id}.{hmac.new(verifier, b'traces', hashlib.sha256).hexdigest()}"
        return {"endpoint": wire.endpoint.removesuffix("/v1/turns") + "/v1/traces", "headers": {"Authorization": f"Bearer {token}"}}

    ids = _Ids()

    def flush(self):
        """Sends everything waiting now; it never raises."""
        wire = _on()
        if wire:
            wire.flush()


deming = _Deming()
