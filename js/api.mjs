import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cortadApi } from "./origin.mjs";
import { VERSION } from "./version.mjs";

// Where the commands talk to Cortad, and the setup session that describe, send and verify share.

export { VERSION };
export const DIR = ".cortad";
const TIMEOUT_MS = 30_000;

export class Stop extends Error {
  constructor(key, vars = {}) { super(key); this.key = key; this.vars = vars; }
}

// CORTAD_URL points a review or staging copy at the commands.
export function apiOf(url) {
  const api = cortadApi(url);
  if (!api) throw new Stop("notOurs", { host: URL.canParse(url) ? new URL(url).host : String(url) });
  return api;
}

export async function post(api, path, body, token) {
  let res;
  try {
    res = await fetch(`${api}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": `cortad/${VERSION} node`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new Stop("unreachable", { reason: e?.cause?.code ?? e?.name ?? "network error" });
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401) throw new Stop(path === "/v1/setup/session" ? "expired" : "sessionExpired");
  throw new Stop("refused", { status: res.status, reason: typeof data.error === "string" ? data.error : res.statusText });
}

export async function writePrivate(root, name, text) {
  await mkdir(join(root, DIR), { recursive: true, mode: 0o700 });
  await writeFile(join(root, DIR, ".gitignore"), "*\n");
  const path = join(root, DIR, name);
  await writeFile(path, text, { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function readSession(root) {
  const raw = await readFile(join(root, DIR, "session.json"), "utf8").catch(() => null);
  if (!raw) throw new Stop("session");
  let s;
  try { s = JSON.parse(raw); } catch { throw new Stop("session"); }
  if (typeof s.session !== "string" || typeof s.api !== "string") throw new Stop("session");
  if (Date.parse(s.expires) <= Date.now()) throw new Stop("sessionExpired");
  apiOf(s.api.replace(/\/api$/, ""));
  return s;
}

// Trades the setup code for a setup session, which reaches only the setup routes and lasts a day,
// so the time spent reading and editing the preview never runs a code out.
export async function openSession(root, api, code) {
  const s = await post(api, "/v1/setup/session", { code });
  if (typeof s.session !== "string") throw new Stop("refused", { status: 200, reason: "no session in the answer" });
  await writePrivate(root, "session.json", `${JSON.stringify({ api, session: s.session, expires: s.expires }, null, 2)}\n`);
  return { api, session: s.session };
}
