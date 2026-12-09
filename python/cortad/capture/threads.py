"""Work an app hands to a thread pool (ThreadPoolExecutor.submit, and so loop.run_in_executor) runs in
the turn it was handed from, so its model calls join that turn instead of going out alone. Only
Cortad's own context variable travels: the work runs in a context holding that one variable, as a pool
thread's own holds none of the app's."""

import contextvars
import sys

from ..state import context


def executor(module, guard):
    def submit(original):
        def submit(self, fn, /, *args, **kwargs):
            store = context.get()
            if store is None or _isolated(self):
                return original(self, fn, *args, **kwargs)
            carried = contextvars.Context()
            carried.run(context.set, store)
            return original(self, carried.run, fn, *args, **kwargs)
        return submit

    return [(module.ThreadPoolExecutor, "submit", submit)]


def _isolated(pool):
    """An interpreter pool (Python 3.14) runs each task in an interpreter of its own, which can be
    handed neither a context nor a turn."""
    interpreter = sys.modules.get("concurrent.futures.interpreter")
    return interpreter is not None and isinstance(pool, interpreter.InterpreterPoolExecutor)
