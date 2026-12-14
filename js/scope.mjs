import { context, now, on } from "./state.mjs";

// The turn a model call belongs to. A turn the app began itself wins; otherwise the scope Cortad
// opened around the incoming request (or deming.run) takes the call. A call with neither goes out on
// its own, and Cortad joins it to its conversation by what it says.

const open = new Set();
const MOST_OPEN = 100;
const MOST_SPANS = 200;
const MOST_WAIT_MS = 10 * 60_000;
let loose = !context;

// Begins a turn in the caller's async context. Where a runtime has no way to enter one, a call joins
// the only open turn.
// ponytail: with several turns open and no async context, calls go out on their own.
export function enter(turn) {
  // The nearest turn still open, never an ended one: turns begun one after another in one context
  // must not chain, or none of them could be freed.
  let parent = context?.getStore();
  while (parent?.ended) parent = parent.parent;
  turn.parent = parent;
  if (!loose) {
    try { context.enterWith(turn); } catch { loose = true; }
  }
  if (loose) {
    open.add(turn);
    if (open.size > MOST_OPEN) open.delete(open.values().next().value);
  }
}

export const leave = (turn) => open.delete(turn);

export function current() {
  let store = context?.getStore();
  while (store?.ended) store = store.parent;
  if (store) return store;
  if (loose && open.size === 1) return open.values().next().value;
  return null;
}

// A model call joins its turn; the first one tells a scope its request is worth watching.
export function adopt(turn, call) {
  turn.calls.push(call);
  call.turn = turn;
  if (turn.calls.length === 1) turn.first?.();
}

// A call with no turn: sent alone once it ends.
export function alone(call) {
  const wire = on();
  if (!wire) return;
  wire.push("turns", { id: crypto.randomUUID(), auto: true, start: call.start, finish: call.end, calls: [call] });
  keepAlive(() => wire.flush());
}

export class Scope {
  constructor(said) {
    this.id = crypto.randomUUID();
    this.start = now();
    this.calls = [];
    this.spans = null;
    this.said = said ?? {};
    this.ended = false;
  }

  // An outbound request that was not a model call: its timing and status, never its body.
  span(step) {
    if (!this.ended && (this.spans ??= []).length < MOST_SPANS) this.spans.push(step);
  }

  // The request is over. The turn goes out once every call in it has ended too: an app can answer
  // first and call a model after, and a stream can outlive the response it feeds.
  close(seen = {}) {
    if (this.ended || this.closing) return;
    this.closing = seen;
    if (this.calls.every((c) => c.end !== undefined)) return this.end(seen);
    const timer = setTimeout(() => this.end(seen), MOST_WAIT_MS);
    timer.unref?.();
  }

  settle() {
    if (this.closing && !this.ended && this.calls.every((c) => c.end !== undefined)) this.end(this.closing);
  }

  // seen: what the request itself shows (status, delivered answer, ids found in it). The app's own
  // words from deming.context or run win over anything read from the request.
  // Resolves once the turn has gone out (or was dropped): what keeps a Worker alive long enough.
  whenEnded() {
    return this.ended ? Promise.resolve() : (this.endedPromise ??= new Promise((resolve) => (this.resolveEnded = resolve)));
  }

  end(seen = {}) {
    if (this.ended) return;
    this.ended = true;
    this.resolveEnded?.();
    const wire = this.calls.length ? on() : null;
    if (!wire) return;
    const user = pick(this.said.user, seen.user);
    const conversation = pick(this.said.conversation, seen.conversation);
    wire.push("turns", {
      id: this.id, auto: true, start: this.start, finish: now(), release: wire.release,
      user: user?.value, user_source: user?.source, conversation: conversation?.value, conversation_source: conversation?.source,
      properties: this.said.properties, replay: this.said.replay, visit: this.said.visit ?? seen.visit,
      status: seen.status, aborted: seen.aborted || undefined, error: seen.error,
      delivered: seen.delivered, calls: this.calls, spans: this.spans, body: seen.body, hidden: this.hidden && new Set(this.hidden),
    });
    keepAlive(() => wire.flush());
  }
}

// Where the runtime freezes the function after its response (Next's and Vercel's request context),
// the send is handed to its waitUntil. A long-running server has neither and sends on its own timer.
export function keepAlive(send) {
  for (const name of ["@next/request-context", "@vercel/request-context"]) {
    const ctx = globalThis[Symbol.for(name)]?.get?.();
    if (typeof ctx?.waitUntil === "function") return ctx.waitUntil(send());
  }
}

const pick = (app, seen) => (app != null && app !== "" ? { value: String(app), source: "app" } : seen ?? null);

// Runs fn inside a scope of its own: a queue job, a socket message, a Worker request. The turn goes
// out when what fn returns settles.
export function within(said, fn, seen) {
  if (!context) return fn();
  const scope = new Scope(said);
  let out;
  try {
    out = context.run(scope, fn);
  } catch (e) {
    scope.close({ ...seen?.(), error: e });
    throw e;
  }
  if (typeof out?.then !== "function") { scope.close(seen?.(out)); return out; }
  return out.then((v) => { scope.close(seen?.(v)); return v; }, (e) => { scope.close({ ...seen?.(), error: e }); throw e; });
}
