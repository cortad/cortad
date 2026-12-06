import { Stop, readSession } from "./api.mjs";
import { allowed, extOf, listFiles, readText } from "./files.mjs";
import { family } from "./rules.mjs";
import { VERSION } from "./version.mjs";
import { bearer, deliver } from "./wire.mjs";

// verify: the Deming lines in this project, and one sample turn sent through the runtime's own
// transport, so Cortad marks the app's step done.

const LINES = /\bdeming\.(begin|wrap|otlp|signal|identify|flush)\s*\(|cortad\.com\/api\/v1\/(traces|turns)\b/g;

export async function verify(root) {
  const session = await readSession(root);
  const lines = await deming(root);
  if (!lines.length) throw new Stop("noLines");
  const t = Date.now();
  const turn = { id: crypto.randomUUID(), conversation: "cortad-verify", user: "cortad-verify", start: t, end: t, input: "Sample turn from cortad verify.", output: "Received.", calls: [], tool_calls: [] };
  let res;
  try {
    res = await deliver(`${session.api}/v1/setup/verify`, bearer(session.session), { sdk: `cortad-js/${VERSION}`, lines, turns: [turn] });
  } catch (e) {
    throw new Stop("unreachable", { reason: e?.cause?.code ?? e?.name ?? "network error" });
  }
  if (res.status === 401) throw new Stop("sessionExpired");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Stop("refused", { status: res.status, reason: typeof data.error === "string" ? data.error : res.statusText });
  }
  return { lines };
}

async function deming(root) {
  const found = [];
  for (const path of await listFiles(root)) {
    const fam = family(extOf(path));
    if (!allowed(path) || !fam || fam.name === "text" || fam.name === "data") continue;
    const text = await readText(root, path).catch(() => null);
    if (!text?.includes("deming.") && !text?.includes("cortad.com/api/v1/")) continue;
    for (const m of text.matchAll(LINES)) {
      found.push({ path, line: text.slice(0, m.index).split("\n").length, what: m[1] ? `deming.${m[1]}` : `/v1/${m[2]}` });
    }
  }
  return found;
}
