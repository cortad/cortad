"""What identify said of each person, laid on their turns as traits when they are sent, as js/people.mjs
keeps them. ponytail: held in this process for at least the 10,000 people identified last, in two
generations, the old one dropped whole when the young one fills; dropping the oldest key one at a time
made every call scan the slots a dict's deletions leave."""

import threading

_MOST_PEOPLE = 10_000
_young, _old = {}, {}
_lock = threading.Lock()


def _held(user):
    if user is None or user == "":
        return None
    key = str(user)
    traits = _young.get(key)
    return traits if traits is not None else _old.get(key)


def keep(user, traits):
    """Each call's traits over the ones before. A person's traits are replaced whole, never changed in
    place, so the wire's thread reads them without the lock."""
    global _young, _old
    with _lock:
        _young[str(user)] = {**(_held(user) or {}), **traits}
        if len(_young) >= _MOST_PEOPLE:
            _old, _young = _young, {}


def traits_of(user, properties=None):
    return beside(_held(user), properties)


def beside(traits, properties):
    """Traits as the app gave them, less any the turn's properties also name: those go out as properties,
    masked. None when none are left."""
    if not isinstance(traits, dict):
        return None
    named = properties if isinstance(properties, dict) else {}
    left = {k: v for k, v in traits.items() if k not in named}
    return left or None
