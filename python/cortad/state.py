"""What every part of Deming in one process shares, as js/state.mjs: the context turns live in, and the
wire."""

import contextvars
import logging
import os
import re
import threading
import time

from .origin import cortad_api
from .version import VERSION
from .wire import KEY_PREFIX, Wire

_RELEASE = ("VERCEL_GIT_COMMIT_SHA", "RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA", "SOURCE_VERSION", "GITHUB_SHA", "K_REVISION")
_RETRY_S = 1.0
_log = logging.getLogger("cortad")
_lock = threading.Lock()
_wire = None
_decided = False
_look_again_at = 0.0

context = contextvars.ContextVar("cortad_turn", default=None)

# Set once import cortad.auto has run: the network layer then sees every model call, and wrap only
# hands the client back.
capturing = False


def now():
    return time.time()


_HEADER_NAME = re.compile(r"[a-z0-9-]{1,64}")


def _user_header(name):
    """The header the app's own gateway sets to the person it signed in, where the app names one in
    CORTAD_USER_HEADER. A client can send any header, so none is read unless the app says so."""
    name = (name or "").strip().lower()
    if name and not _HEADER_NAME.fullmatch(name):
        _log.warning("cortad: CORTAD_USER_HEADER is not a header name, so no person is read from requests.")
        return None
    return name or None


def _health_mask(value):
    """CORTAD_MASK=health masks a health conversation's identifiers too (health.py). Any other value turns
    it on as well, with a warning: a misspelled opt-in must not send what it meant to mask."""
    value = (value or "").strip().lower()
    if not value:
        return False
    if value != "health":
        _log.warning('cortad: CORTAD_MASK is not "health"; health masking is on.')
    return True


def on():
    """The wire, or None while Deming is off. A missing key is looked for again a second later: an app
    that loads its .env after import cortad.auto still turns Deming on. A wrong key or address stays
    off; it was said once."""
    global _wire, _decided, _look_again_at
    if _decided:
        return _wire
    t = time.monotonic()
    if t < _look_again_at:
        return None
    with _lock:
        if _decided:
            return _wire
        env = os.environ
        key = env.get("CORTAD_API_KEY")
        if not key or env.get("CORTAD_DISABLED", "").lower() in ("1", "true", "yes"):
            _look_again_at = t + _RETRY_S
            return None
        api = cortad_api(env.get("CORTAD_URL"))
        if not key.startswith(KEY_PREFIX):
            _log.warning("cortad: CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.")
        elif not api:
            _log.warning("cortad: CORTAD_URL is not Cortad, so Deming is off.")
        else:
            release = next((env[k] for k in _RELEASE if env.get(k)), None)
            _wire = Wire(f"{api}/v1/turns", key, f"cortad-python/{VERSION}", release, _user_header(env.get("CORTAD_USER_HEADER")), _health_mask(env.get("CORTAD_MASK")))
        _decided = True
    return _wire
