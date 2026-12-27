import { encode } from "./encode.mjs";
import { cleaner } from "./health.mjs";
import { scrub } from "./pii.mjs";
import { shape } from "./shapes.mjs";

// The way out of the app: bounded buffers of finished records, serialized, gzipped and posted by a
// background flush that no request waits for. Nothing here throws into the app. A timer runs only
// while something waits to go, and it never holds a process open.

const BATCH = 50;
const MOST = 10_000;
const IDLE_MS = 1_000;
const TIMEOUT_MS = 5_000;
const MOST_BACKOFF_MS = 60_000;
const ATTEMPTS = 5;
const WIRE = 1;
export const KEY_PREFIX = "ct_ing_";
const KEY_ID_LENGTH = KEY_PREFIX.length + 8;

export class Wire {
  constructor({ endpoint, key, sdk, release, userHeader, health = false }) {
    this.endpoint = endpoint;
    this.key = key;
    this.sdk = sdk;
    this.release = release;
    this.userHeader = userHeader;
    this.health = health;
    this.turns = [];
    this.signals = [];
    this.dropped = 0;
    this.timer = null;
    this.sending = null;
    this.backoff = 0;
    this.failures = 0;
    this.refused = false;
    this.sign = null;
    this.digest = null;
    // A script that ends on its own sends what is left before it exits.
    globalThis.process?.on?.("beforeExit", () => { if (this.pending()) void this.flush(); });
  }

  push(kind, record) {
    if (this.refused) return;
    const list = this[kind];
    list.push(record);
    while (list.length > MOST) { list.shift(); this.dropped++; }
    this.soon(this.turns.length + this.signals.length >= BATCH ? 0 : IDLE_MS);
  }

  pending() { return this.turns.length + this.signals.length > 0; }

  soon(ms) {
    if (this.timer || this.sending) return;
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, Math.max(ms, this.backoff));
    this.timer.unref?.();
  }

  // Sends everything waiting now and resolves when it is out; it never rejects.
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.sending ??= this.drain().catch(() => {}).finally(() => {
      this.sending = null;
      if (this.pending() && !this.refused) this.soon(IDLE_MS);
    });
    return this.sending;
  }

  async drain() {
    while (this.pending() && !this.refused) {
      const batch = { turns: this.turns.splice(0, BATCH), signals: this.signals.splice(0, BATCH) };
      const answer = await this.post(batch);
      if (answer === "sent") { this.failures = 0; this.backoff = 0; continue; }
      if (answer === "retry" && ++this.failures < ATTEMPTS) {
        this.turns.unshift(...batch.turns);
        this.signals.unshift(...batch.signals);
        this.backoff = Math.max(this.backoff, Math.min(MOST_BACKOFF_MS, 1000 * 2 ** this.failures));
        return;
      }
      this.dropped += batch.turns.length + batch.signals.length;
      this.failures = 0;
    }
  }

  // Each turn is read, masked and encoded on its own, and each of its calls, with the app given the
  // event loop between, so a batch of long conversations never holds up a request.
  async post(batch) {
    const dropped = this.dropped;
    let res;
    try {
      this.sign ??= signer(this.key);
      this.digest ??= digester(this.key);
      // Encoded once: reading a call gives its bytes back, so a retried batch sends what it encoded.
      const turns = [];
      for (const t of batch.turns) {
        if (t.encoded === undefined) t.encoded = await encoded(t, this.digest, this.health);
        if (t.encoded) turns.push(t.encoded);
        await breath();
      }
      if (!turns.length && !batch.signals.length) return "sent";
      res = await deliver(this.endpoint, this.sign, { sdk: this.sdk, release: this.release, dropped, signals: batch.signals }, turns, cleaner(this.health));
    } catch {
      return "retry";
    }
    if (res.ok) { this.dropped -= dropped; return "sent"; }
    if (res.status === 401 || res.status === 403) {
      this.refused = true;
      console.warn("cortad: the API key was refused, so Deming is off until the app restarts with a valid CORTAD_API_KEY.");
      return "drop";
    }
    if (res.status === 429 || res.status >= 500) {
      const wait = Number(res.headers.get("retry-after"));
      if (wait > 0) this.backoff = Math.min(MOST_BACKOFF_MS, wait * 1000);
      return "retry";
    }
    return "drop";
  }
}

// One request as the runtime makes it: gzipped, with the headers credentials gives for its bytes.
// verify sends its sample through the same path. turns, when given, are already encoded.
export async function deliver(endpoint, credentials, payload, turns, clean = scrub) {
  const head = encode(payload, turns ? clean : undefined);
  const text = turns ? `${head.slice(0, -1)},"turns":[${turns.join(",")}]}` : head;
  const body = (await gzip(text)) ?? new TextEncoder().encode(text);
  return fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", ...(body.gzipped ? { "content-encoding": "gzip" } : {}), ...(await credentials(body)) },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

// The API key never leaves the app. Each request carries the key's id, a time, a nonce used once
// and an HMAC over them and the body, keyed with the key's SHA-256, which is all Cortad stores.
export function signer(key) {
  const utf8 = (text) => new TextEncoder().encode(text);
  const hmac = crypto.subtle.digest("SHA-256", utf8(key))
    .then((digest) => crypto.subtle.importKey("raw", utf8(hex(digest)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]));
  hmac.catch(() => {});
  return async (body) => {
    const timestamp = Date.now();
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
    const payload = `v${WIRE}.${timestamp}.${nonce}.${hex(await crypto.subtle.digest("SHA-256", body))}`;
    const signature = hex(await crypto.subtle.sign("HMAC", await hmac, utf8(payload)));
    return { "x-cortad-key": key.slice(0, KEY_ID_LENGTH), "x-cortad-timestamp": String(timestamp), "x-cortad-nonce": nonce, "x-cortad-signature": `v${WIRE}=${signature}` };
  };
}

// The app's own ids for a person and a conversation never leave the app: each goes out as an HMAC
// keyed with the API key, of which Cortad keeps only the SHA-256, so no one there can test a guessed id
// (an email, a phone number) against it. send-history makes the same digests with the same key, and
// Cortad keys them again with the account's own key on arrival.
export function digester(key) {
  const utf8 = (text) => new TextEncoder().encode(text);
  const hmac = crypto.subtle.importKey("raw", utf8(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  hmac.catch(() => {});
  return async (kind, id) => (id == null || id === "" ? undefined : hex(await crypto.subtle.sign("HMAC", await hmac, utf8(`cortad:${kind}:${id}`))));
}

export const bearer = (token) => async () => ({ authorization: `Bearer ${token}` });

// A turn Cortad opened whose every call sent a body that read as no model's (a chat app's own
// /messages, a mail API's) made no model call, and goes nowhere.
async function encoded(t, digest, health) {
  const spoke = t.auto && t.calls?.length > 0 && t.calls.every((c) => c.http?.sent?.length > 0);
  const s = shape(t);
  if (spoke && !s.calls.length) return null;
  s.user = await digest("user", t.user);
  s.conversation = await digest("conversation", s.conversation);
  if (s.gists) {
    s.links = await digests(s.gists.links);
    s.answers = await digests(s.gists.answers);
    delete s.gists;
  }
  if (health) s.mask = "health";
  const clean = cleaner(health, t.hidden);
  // Masking is most of the cost: each call is masked on its own, the app given the event loop between.
  const { calls, ...rest } = s;
  const parts = [];
  for (const call of calls) {
    parts.push(encode(call, clean));
    await breath();
  }
  return `{"calls":[${parts.join(",")}],${encode(rest, clean).slice(1)}`;
}

// Words that let Cortad join a turn to its conversation, sent as digests only.
export const digests = (texts) => Promise.all(texts.map(async (t) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t))).slice(0, 32)));

const breath = () => new Promise((resolve) => (typeof setImmediate === "function" ? setImmediate(resolve) : setTimeout(resolve, 0)));

const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

async function gzip(text) {
  if (typeof CompressionStream === "undefined") return null;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  bytes.gzipped = true;
  return bytes;
}
