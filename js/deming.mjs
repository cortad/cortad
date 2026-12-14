import { turnAround } from "./capture/runtimes.mjs";
import { hide } from "./health.mjs";
import { hook, warnOnce } from "./hooks.mjs";
import { conversationOf, personOf, visitOf } from "./infer.mjs";
import { Scope, alone, current, enter, keepAlive, leave, within } from "./scope.mjs";
import { capture, context, now, on } from "./state.mjs";
import { KEY_PREFIX } from "./wire.mjs";

// Deming in the app. Every call returns at once and never throws into the app: a turn is a plain
// object filled by reference, and serializing and sending happen on the wire's background flush.
// With no CORTAD_API_KEY, or with CORTAD_DISABLED=1, every call does nothing.

// What identify said of each person, laid on their later turns under the properties begin sets.
// ponytail: held in this process for at least the 10,000 people identified last, in two generations:
// a person identified joins the young one, and when it fills the old one is dropped whole. Dropping
// the oldest key one at a time made every call scan the holes a Map's deletions leave. A person
// identified only in another instance carries nothing here.
const MOST_PEOPLE = 10_000;
let young = new Map();
let old = new Map();
const traitsOf = (user) => {
  if (user == null || user === "") return undefined;
  const key = String(user);
  return young.get(key) ?? old.get(key);
};

class Turn {
  constructor({ user, conversation, input, properties, replay, visit }, wire) {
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
    leave(this);
    on()?.push("turns", this);
  }
}

const idle = () => ({ id: crypto.randomUUID(), end() {} });

function track(call) {
  if (!on()) return null;
  call.start = now();
  const turn = current();
  turn?.calls.push(call);
  call.done = (error) => {
    if (call.end !== undefined) return;
    call.end = now();
    if (error !== undefined) call.error = error;
    if (!turn) alone(call);
    else turn.settle?.();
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

const MOST_SEND_MS = 2_000;
const sendWithin = (context) => {
  const left = typeof context?.getRemainingTimeInMillis === "function" ? context.getRemainingTimeInMillis() - 250 : MOST_SEND_MS;
  const send = on()?.flush();
  return send ? Promise.race([send, new Promise((r) => setTimeout(r, Math.max(0, Math.min(MOST_SEND_MS, left))).unref?.())]) : Promise.resolve();
};

const headerOf = (headers, name) => headers && Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];

// An API Gateway (REST or HTTP) or Function URL event, as the request infer.mjs reads: its user is the
// one the gateway's authorizer verified before the function ran (a JWT or Cognito authorizer's claims,
// a Lambda authorizer's principal or context).
function requestOf(event) {
  if (!event || typeof event !== "object") return { headers: {} };
  const headers = Object.fromEntries(Object.entries(event.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const query = event.queryStringParameters ?? undefined;
  const authorizer = event.requestContext?.authorizer;
  const user = authorizer?.jwt?.claims ?? authorizer?.claims ?? (authorizer?.principalId ? { id: authorizer.principalId } : authorizer?.lambda);
  let body;
  try { body = typeof event.body === "string" ? JSON.parse(event.isBase64Encoded ? atob(event.body) : event.body) : event.body; } catch {}
  return { url: event.rawPath ?? event.path ?? "", headers, params: event.pathParameters ?? undefined, query, body, user };
}

export const deming = {
  begin(fields) {
    const wire = on();
    if (!wire) return idle();
    const turn = new Turn(fields ?? {}, wire);
    enter(turn);
    return turn;
  },

  // With the register line in place every model call is already seen on the network, so the client
  // comes back as it is.
  wrap(client) {
    return capture.on || !on() ? client : hook(client, track);
  },

  // The person and conversation of the turn Cortad opened around this request, where the request
  // alone does not show them.
  context({ user, conversation, properties, replay, visit } = {}) {
    const store = context?.getStore();
    const scope = store instanceof Scope ? store : store?.parent instanceof Scope ? store.parent : null;
    if (!scope) return;
    if (user != null && user !== "") scope.said.user = String(user);
    if (conversation != null && conversation !== "") scope.said.conversation = String(conversation);
    if (properties) scope.said.properties = { ...scope.said.properties, ...properties };
    if (replay) scope.said.replay = String(replay);
    if (visit) scope.said.visit = String(visit);
  },

  // A turn around work no incoming request starts: a queue job, a socket message.
  run(fn, said) {
    return within(said, fn);
  },

  // A fetch-style handler (Cloudflare Workers, Bun.serve, Deno.serve, edge functions) with a turn
  // around each request and the send kept alive past the response.
  handler(target) {
    const wrapFetch = (fetch) => function (request, env, ctx) {
      const { out, ended } = turnAround(fetch, this, [request, env, ctx]);
      const host = typeof ctx?.waitUntil === "function" ? ctx : typeof env?.waitUntil === "function" ? env : null;
      const send = () => ended.then(() => on()?.flush());
      if (host) host.waitUntil(send().catch(() => {})); else keepAlive(send);
      return out;
    };
    if (typeof target === "function") return wrapFetch(target);
    if (typeof target?.fetch === "function") return { ...target, fetch: wrapFetch(target.fetch) };
    return target;
  },

  // An AWS Lambda handler: a turn around each invocation, its ids read from an API Gateway or
  // Function URL event, and the send finished before the handler returns, since Lambda freezes the
  // process then. The send is given what the invocation has left, two seconds at most.
  lambda(handler) {
    if (typeof handler !== "function") return handler;
    return function (event, context, ...rest) {
      const req = requestOf(event);
      const out = within(undefined, () => handler.call(this, event, context, ...rest), (res) => ({
        status: res?.statusCode, user: personOf(req), conversation: conversationOf(req), visit: visitOf(req),
        delivered: typeof res?.body === "string" ? { type: headerOf(res.headers, "content-type") ?? "application/json", parts: [res.body] } : undefined,
      }));
      const sent = () => sendWithin(context);
      return Promise.resolve(out).then(async (v) => { await sent(); return v; }, async (e) => { await sent(); throw e; });
    };
  },

  signal(turnId, name, options) {
    on()?.push("signals", { turn: turnId, name, comment: options?.comment, at: Date.now() });
  },

  // Names the person of the request being answered, as context does, and lays their traits on this
  // turn and their later ones.
  identify(user, traits) {
    if (!on() || user == null || user === "") return;
    deming.context({ user });
    if (!traits) return;
    young.set(String(user), { ...traitsOf(user), ...traits });
    if (young.size >= MOST_PEOPLE) [old, young] = [young, new Map()];
  },

  // Words masked anywhere in the current request's turn, a patient's name say, as [redacted:hidden].
  // They stay in this process and never leave it.
  hide(...phrases) {
    if (!on()) return;
    const turn = current();
    if (turn) {
      if (!hide((turn.hidden ??= new Set()), phrases.flat())) warnOnce("hide-limits", "hide holds at most 100 phrases of 200 characters; the rest are not masked.");
    } else if (context?.getStore()?.ended) {
      warnOnce("hide-late", "hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.");
    } else {
      warnOnce("hide-outside", "hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.");
    }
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

