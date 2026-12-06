import { hook } from "./hooks.mjs";
import { cortadApi } from "./origin.mjs";
import { VERSION } from "./version.mjs";
import { KEY_PREFIX, Wire } from "./wire.mjs";

// Deming in the app. Every call returns at once and never throws into the app: a turn is a plain
// object filled by reference, and serializing and sending happen on the wire's background flush.
// With no CORTAD_API_KEY, or with CORTAD_DISABLED=1, every call does nothing.

const RELEASE = ["VERCEL_GIT_COMMIT_SHA", "CF_PAGES_COMMIT_SHA", "RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA", "SOURCE_VERSION", "GITHUB_SHA", "K_REVISION"];
const Context = globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncLocalStorage ?? globalThis.AsyncLocalStorage;
const context = Context ? new Context() : null;
const open = new Set();
const MOST_OPEN = 100;
const now = () => performance.timeOrigin + performance.now();
let wire;
let loose = !context;

function on() {
  if (wire !== undefined) return wire;
  const env = globalThis.process?.env ?? {};
  if (!env.CORTAD_API_KEY || /^(1|true|yes)$/i.test(env.CORTAD_DISABLED ?? "")) return (wire = null);
  if (!env.CORTAD_API_KEY.startsWith(KEY_PREFIX)) {
    console.warn("cortad: CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.");
    return (wire = null);
  }
  const api = cortadApi(env.CORTAD_URL);
  if (!api) {
    console.warn("cortad: CORTAD_URL is not Cortad, so Deming is off.");
    return (wire = null);
  }
  return (wire = new Wire({ endpoint: `${api}/v1/turns`, key: env.CORTAD_API_KEY, sdk: `cortad-js/${VERSION}`, release: RELEASE.map((k) => env[k]).find(Boolean) }));
}

// What identify said of each person, laid on their later turns under the properties begin sets.
// ponytail: held in this process for the 10,000 people identified last; a person identified only in
// another instance carries nothing here.
const TRAITS = new Map();
const MOST_PEOPLE = 10_000;
const traitsOf = (user) => (user == null || user === "" ? undefined : TRAITS.get(String(user)));

class Turn {
  constructor({ user, conversation, input, properties, replay, visit }) {
    this.id = crypto.randomUUID();
    this.user = user;
    this.conversation = conversation;
    this.input = input;
    const traits = traitsOf(user);
    this.properties = traits ? { ...traits, ...properties } : properties;
    this.replay = replay;
    this.visit = visit;
    this.release = wire.release;
    this.start = now();
    this.calls = [];
    this.ended = false;
  }

  end(output) {
    if (this.ended) return;
    this.ended = true;
    this.finish = now();
    if (output instanceof Error) this.error = output;
    else this.output = output;
    open.delete(this);
    wire.push("turns", this);
  }
}

const idle = () => ({ id: crypto.randomUUID(), end() {} });

// The turn a model call belongs to: the one begun in the same async context. Where a runtime has no
// way to enter one, a call joins the only open turn.
// ponytail: with several turns open and no async context, calls go out on their own.
function current() {
  const turn = context?.getStore();
  if (turn && !turn.ended) return turn;
  if (loose && open.size === 1) return open.values().next().value;
  return null;
}

function track(call) {
  if (!on()) return null;
  call.start = now();
  const turn = current();
  if (turn) turn.calls.push(call);
  call.done = (error) => {
    if (call.end !== undefined) return;
    call.end = now();
    if (error !== undefined) call.error = error;
    if (!turn) wire.push("turns", { id: crypto.randomUUID(), start: call.start, finish: call.end, calls: [call] });
  };
  return call;
}

// A span processor that gives each span the conversation, person and visit of the span it starts
// under. A batch exporter sends spans as they end, so a turn longer than its delay leaves in parts,
// and the app's own span, where those ids are set, ends last; carried down, every part names them.
// @opentelemetry/api keys the active span with Symbol.for of this name.
const SPAN_KEY = Symbol.for("OpenTelemetry Context Key SPAN");
const CARRIED = ["gen_ai.conversation.id", "user.id", "cortad.visit"];
const IDS = Object.freeze({
  onStart(span, parentContext) {
    const from = parentContext?.getValue?.(SPAN_KEY)?.attributes;
    if (!from) return;
    for (const k of CARRIED) if (from[k] !== undefined && span.attributes?.[k] === undefined) span.setAttribute(k, from[k]);
  },
  onEnd() {},
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
});

export const deming = {
  begin(fields) {
    if (!on()) return idle();
    const turn = new Turn(fields ?? {});
    if (!loose) {
      try { context.enterWith(turn); } catch { loose = true; }
    }
    if (loose) {
      open.add(turn);
      if (open.size > MOST_OPEN) open.delete(open.values().next().value);
    }
    return turn;
  },

  wrap(client) {
    return on() ? hook(client, track) : client;
  },

  signal(turnId, name, options) {
    on()?.push("signals", { turn: turnId, name, comment: options?.comment, at: Date.now() });
  },

  identify(user, traits) {
    if (!on() || user == null || user === "" || !traits) return;
    const key = String(user);
    const was = TRAITS.get(key);
    TRAITS.delete(key);
    TRAITS.set(key, { ...was, ...traits });
    if (TRAITS.size > MOST_PEOPLE) TRAITS.delete(TRAITS.keys().next().value);
  },

  // Where an app's own OpenTelemetry exports to Cortad: the traces endpoint, and a token derived from
  // the API key that is worth traces alone, so the key never sits in an exporter's header. Null while
  // Deming is off.
  otlp() {
    const w = on();
    const crypto = globalThis.process?.getBuiltinModule?.("node:crypto");
    if (!w || !crypto) return null;
    const verifier = crypto.createHash("sha256").update(w.key).digest("hex");
    const token = `ct_trc_${w.key.slice(KEY_PREFIX.length, KEY_PREFIX.length + 8)}.${crypto.createHmac("sha256", verifier).update("traces").digest("hex")}`;
    return { url: w.endpoint.replace(/\/v1\/turns$/, "/v1/traces"), headers: { Authorization: `Bearer ${token}` } };
  },

  ids: IDS,

  flush() {
    return on()?.flush() ?? Promise.resolve();
  },
};
