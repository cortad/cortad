import { cortadApi } from "./origin.mjs";
import { VERSION } from "./version.mjs";
import { KEY_PREFIX, Wire } from "./wire.mjs";

// What every part of Deming in one process shares: the async context turns live in, and the wire.
// Two copies of the package (a dependency's and the app's) share one context through the global
// symbol, so a call made by one is still seen inside a request the other opened.

const RELEASE = ["VERCEL_GIT_COMMIT_SHA", "CF_PAGES_COMMIT_SHA", "RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA", "SOURCE_VERSION", "GITHUB_SHA", "K_REVISION"];
const SHARED = Symbol.for("cortad.context");
const Context = globalThis.process?.getBuiltinModule?.("node:async_hooks")?.AsyncLocalStorage ?? globalThis.AsyncLocalStorage;

export const context = Context ? (globalThis[SHARED] ??= new Context()) : null;
export const now = () => performance.timeOrigin + performance.now();

// A missing key is looked for again a second later: an app that loads its .env after the register
// line still turns Deming on. A wrong key or address stays off; it was said once.
const RETRY_MS = 1_000;
let wire;
let lookAgainAt = 0;

export function on() {
  if (wire !== undefined) return wire;
  const t = performance.now();
  if (t < lookAgainAt) return null;
  const env = globalThis.process?.env ?? {};
  if (!env.CORTAD_API_KEY || /^(1|true|yes)$/i.test(env.CORTAD_DISABLED ?? "")) {
    lookAgainAt = t + RETRY_MS;
    return null;
  }
  if (!env.CORTAD_API_KEY.startsWith(KEY_PREFIX)) {
    console.warn("cortad: CORTAD_API_KEY is not a Cortad API key, so Deming is off. Copy the key from Cortad.");
    return (wire = null);
  }
  const api = cortadApi(env.CORTAD_URL);
  if (!api) {
    console.warn("cortad: CORTAD_URL is not Cortad, so Deming is off.");
    return (wire = null);
  }
  return (wire = new Wire({ endpoint: `${api}/v1/turns`, key: env.CORTAD_API_KEY, sdk: `cortad-js/${VERSION}`, release: RELEASE.map((k) => env[k]).find(Boolean), userHeader: userHeader(env.CORTAD_USER_HEADER), health: healthMask(env.CORTAD_MASK) }));
}

// CORTAD_MASK=health masks a health conversation's identifiers too (js/health.mjs). Any other value
// turns it on as well, with a warning: a misspelled opt-in must not send what it meant to mask.
function healthMask(value = "") {
  const v = value.trim().toLowerCase();
  if (!v) return false;
  if (v !== "health") console.warn('cortad: CORTAD_MASK is not "health"; health masking is on.');
  return true;
}

// The header the app's own gateway sets to the person it signed in, where the app names one in
// CORTAD_USER_HEADER. A client can send any header, so none is read unless the app says so.
function userHeader(name = "") {
  name = name.trim().toLowerCase();
  if (!name || /^[a-z0-9-]{1,64}$/.test(name)) return name || undefined;
  console.warn("cortad: CORTAD_USER_HEADER is not a header name, so no person is read from requests.");
  return undefined;
}

// Set once the register line has run: the network layer then sees every model call, and wrap only
// hands the client back.
export const capture = (globalThis[Symbol.for("cortad.capture")] ??= { on: false });
