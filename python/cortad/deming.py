"""Deming in the app, as js/deming.mjs. Every call returns at once and never raises into the app: a turn
is a plain object filled by reference, and serializing and sending happen on the wire's own thread.
With no CORTAD_API_KEY, or with CORTAD_DISABLED=1, every call does nothing."""

import hashlib
import hmac
import threading
import time
import uuid

from . import state
from .health import hide
from .hooks import hook, warn_once
from .scope import Scope, adopt, alone, current, enter, hidden_lock, settled, within
from .state import context, now, on
from .wire import KEY_PREFIX


# What identify said of each person, laid on their later turns under the properties begin sets, as
# js/deming.mjs keeps them. ponytail: held in this process for at least the 10,000 people identified
# last, in two generations, the old one dropped whole when the young one fills; dropping the oldest key
# one at a time made every call scan the slots a dict's deletions leave.
_young, _old = {}, {}
_traits_lock = threading.Lock()
_MOST_PEOPLE = 10_000


def _traits_of(user):
    if user is None or user == "":
        return None
    key = str(user)
    traits = _young.get(key)
    return traits if traits is not None else _old.get(key)


class Turn:
    def __init__(self, wire, user=None, conversation=None, input=None, properties=None, replay=None, visit=None):
        self.id = str(uuid.uuid4())
        traits = _traits_of(user)
        if traits:
            properties = {**traits, **(properties or {})}
        self.user, self.conversation, self.input, self.properties, self.replay, self.visit = user, conversation, input, properties, replay, visit
        self.release = wire.release
        self.start = now()
        self.finish = self.output = self.error = None
        self.calls = []
        self.ended = False

    def end(self, output=None):
        """The answer as the person received it, or the exception that ended the turn."""
        if self.ended:
            return
        self.ended = True
        self.finish = now()
        if isinstance(output, BaseException):
            self.error = output
        else:
            self.output = output
        wire = on()
        if wire is not None:
            wire.push("turns", self)


class _Idle:
    def __init__(self):
        self.id = str(uuid.uuid4())

    def end(self, output=None):
        pass


class _Call:
    def __init__(self, provider, host, api, params):
        self.provider, self.host, self.api, self.params = provider, host, api, params
        self.result = self.chunks = self.first = self.end = self.error = self.turn = None
        self.start = now()
        turn = current()
        if turn is not None:
            adopt(turn, self)

    def done(self, error=None):
        if self.end is not None:
            return
        self.end = now()
        if error is not None:
            self.error = error
        if self.turn is None:
            alone(self)
        else:
            settled(self)


def _track(provider, host, api, params):
    return _Call(provider, host, api, params) if on() else None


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
        wire = on()
        if wire is None:
            return _Idle()
        turn = Turn(wire, user, conversation, input, properties, replay, visit)
        enter(turn)
        return turn

    def wrap(self, client):
        """With import cortad.auto in place every model call is already seen on the network, so the
        client comes back as it is."""
        return client if state.capturing or on() is None else hook(client, _track)

    def context(self, user=None, conversation=None, properties=None, replay=None, visit=None):
        """The person and conversation of the turn Cortad opened around this request, where the request
        alone does not show them."""
        store = context.get()
        scope = store if isinstance(store, Scope) else getattr(store, "parent", None)
        if not isinstance(scope, Scope):
            return
        said = scope.said
        if user is not None and user != "":
            said["user"] = str(user)
        if conversation is not None and conversation != "":
            said["conversation"] = str(conversation)
        if properties:
            said["properties"] = {**(said.get("properties") or {}), **properties}
        if replay:
            said["replay"] = str(replay)
        if visit:
            said["visit"] = str(visit)

    def run(self, fn, user=None, conversation=None, properties=None, replay=None, visit=None):
        """A turn around work no incoming request starts: a queue job, a socket message. fn may be a
        coroutine function; the turn then goes out once what it returns has been awaited."""
        return within({"user": user, "conversation": conversation, "properties": properties, "replay": replay, "visit": visit}, fn)

    def signal(self, turn_id, name, comment=None):
        wire = on()
        if wire:
            wire.push("signals", {"turn": turn_id, "name": name, "comment": comment, "at": round(time.time() * 1000)})

    def identify(self, user, traits=None):
        """Names the person of the request being answered, as context does, and lays their traits on
        this turn and their later ones."""
        if on() is None or user is None or user == "":
            return
        self.context(user=user)
        if not traits:
            return
        global _young, _old
        with _traits_lock:
            _young[str(user)] = {**(_traits_of(user) or {}), **traits}
            if len(_young) >= _MOST_PEOPLE:
                _old, _young = _young, {}

    def hide(self, *phrases):
        """Masks these words anywhere in the current request's turn, at most 100 phrases of 200 characters
        each. Outside a request it does nothing and warns once; mask the text yourself before the call."""
        if on() is None:
            return
        turn = current()
        if turn is None:
            if getattr(context.get(), "ended", False):
                warn_once("hide-late", "hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.")
            else:
                warn_once("hide-outside", "hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.")
            return
        with hidden_lock:
            if getattr(turn, "hidden", None) is None:
                turn.hidden = set()
            fit = hide(turn.hidden, [p for item in phrases for p in (item if isinstance(item, (list, tuple)) else [item])])
        if not fit:
            warn_once("hide-limits", "hide holds at most 100 phrases of 200 characters; the rest are not masked.")

    def otlp(self):
        """Where the app's own OpenTelemetry exports to Cortad, as OTLPSpanExporter's arguments: the
        traces endpoint and a token derived from the API key that is worth traces alone, so the key
        never sits in an exporter's header. None while Deming is off."""
        wire = on()
        if wire is None:
            return None
        verifier = hashlib.sha256(wire.key.encode("utf-8")).hexdigest().encode("ascii")
        key_id = wire.key[len(KEY_PREFIX):len(KEY_PREFIX) + 8]
        token = f"ct_trc_{key_id}.{hmac.new(verifier, b'traces', hashlib.sha256).hexdigest()}"
        return {"endpoint": wire.endpoint.removesuffix("/v1/turns") + "/v1/traces", "headers": {"Authorization": f"Bearer {token}"}}

    ids = _Ids()

    def flush(self):
        """Sends everything waiting now; it never raises."""
        wire = on()
        if wire:
            wire.flush()


deming = _Deming()
