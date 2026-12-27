"""Every outbound request, whatever client made it, as js/capture/net.mjs. A model call keeps its request
and response bytes (by reference; bytes cannot change) for the flush to read; any other request made
while a turn is open keeps only its method, host, path, status and timing. Nothing here changes a
request, a response or when the app sees either."""

from ..scope import adopt, alone, current, settled
from ..state import now, on
from .budget import release, room
from .match import api_of, host_of, path_of, provider_of


class Call:
    """A model call seen on the network."""

    __slots__ = ("provider", "host", "api", "path", "start", "first", "end", "error", "status", "http", "loose", "turn")

    def __init__(self, provider, host, api, path):
        self.provider, self.host, self.api, self.path = provider, host, api, path
        self.start = now()
        self.first = self.end = self.error = self.turn = None
        self.status = 0
        self.http = {"sent": [], "got": [], "bytes": 0, "status": 0, "type": None, "encoding": None}
        self.loose = False

    def __del__(self):
        # A call never read (its turn never ended, its stream never finished) gives its bytes back.
        if self.http is not None:
            release(self)


class Step:
    """A request made inside a turn that was not a model call."""

    __slots__ = ("method", "host", "path", "start", "end", "status")
    http = None

    def __init__(self, method, host, path):
        self.method, self.host, self.path = method, host, path
        self.start = now()
        self.end = None
        self.status = 0


class AbortError(Exception):
    pass


def abort():
    return AbortError("The response was cut off before it finished.")


def begin(method, origin, target):
    """What one outbound request will be recorded as: a Call, a Step, or None for nothing. origin: the
    scheme and host, or the whole URL; target: the request's path, or the whole URL. What every outbound
    request pays; test/python/bench_capture.py times it."""
    turn = current()
    if turn is None and method not in ("POST", "post"):
        return None
    path = path_of(target)
    api = api_of(method, path, origin)
    if api is None:
        if turn is None or _own(origin, path):
            return None
        step = Step(method, host_of(origin), path)
        span = getattr(turn, "span", None)
        if span is not None:
            span(step)
        return step
    if on() is None:
        return None
    host = host_of(origin)
    call = Call(provider_of(host, api), host, api, path)
    if turn is None:
        call.loose = True
    else:
        adopt(turn, call)
    return call


def sent(rec, part):
    """part: bytes or text as it went; a buffer that could change is copied."""
    h = rec.http
    if h is not None and part and room(h, len(part)):
        h["sent"].append(part if isinstance(part, (bytes, str)) else bytes(part))


def got(rec, part):
    h = rec.http
    if h is None or not part:
        return
    if rec.first is None:
        rec.first = now()
    if room(h, len(part)):
        h["got"].append(part if isinstance(part, bytes) else bytes(part))


def answered(rec, status, kind=None, encoding=None):
    """The status line, and the headers the flush reads the body by."""
    rec.status = status
    h = rec.http
    if h is not None:
        h["status"], h["type"], h["encoding"] = status, kind, encoding


def finish(rec, error=None):
    if rec is None or rec.end is not None:
        return
    rec.end = now()
    if isinstance(rec, Call):
        if error is not None:
            rec.error = error
        if rec.loose:
            alone(rec)
        else:
            settled(rec)


def _own(origin, path):
    """Deming's own sends (its API, under /api/v1/) are never a step of the app's turn."""
    wire = on()
    return wire is not None and path.startswith("/api/v1/") and host_of(origin) == host_of(wire.endpoint)
