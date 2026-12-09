"""import cortad.auto, first in the file the app starts from: every model call the app makes, by any
client, and a turn around every request its server answers, with no other line of code, as
import "cortad/register" does in Node. Installed once per process, before the key is read, so an app
that loads its .env afterwards is still seen; until CORTAD_API_KEY is set, nothing is kept or sent."""

from . import state
from .capture.install import install

if not state.capturing:
    state.capturing = True
    install()
