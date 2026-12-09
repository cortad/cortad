import { Stop, readSession } from "./api.mjs";
import { allowed, extOf, listFiles, readText } from "./files.mjs";
import { CLIENTS, EVALS, TESTS, TOOLING, family } from "./rules.mjs";
import { VERSION } from "./version.mjs";
import { bearer, deliver } from "./wire.mjs";

// verify: the Deming lines in this project, the model clients still created without deming.wrap, and
// one sample turn sent through the runtime's own transport, so Cortad marks the app's step done.

const LINES = /\bdeming\.(begin|wrap|otlp|signal|identify|flush)\s*\(|cortad\.com\/api\/v1\/(traces|turns)\b/g;

export async function verify(root) {
  const session = await readSession(root);
  const { lines, unwrapped } = await deming(root);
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
  return { lines, unwrapped };
}

// How far back from a client's construction the call around it is looked for.
const WRAP_REACH = 300;
const WRAP = /deming\.wrap\s*$/;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Whether the client made at `at` is wrapped: inside a deming.wrap( call still open around it, or
// assigned to a name this file hands to deming.wrap.
function wrapped(text, at) {
  for (let i = at - 1, depth = 0; i >= Math.max(0, at - WRAP_REACH); i--) {
    if (text[i] === ")") depth++;
    else if (text[i] === "(" && depth-- === 0) {
      if (WRAP.test(text.slice(Math.max(0, i - 20), i))) return true;
      depth = 0;
    }
  }
  const name = /([\w$.]+)\s*=\s*(?:new\s+)?(?:[\w$]+\.)?$/.exec(text.slice(Math.max(0, at - 120), at))?.[1];
  return Boolean(name && new RegExp(`deming\\.wrap\\(\\s*${escape(name)}\\s*[),]`).test(text));
}

async function deming(root) {
  const lines = [];
  const unwrapped = [];
  const lineAt = (text, index) => text.slice(0, index).split("\n").length;
  for (const path of await listFiles(root)) {
    const fam = family(extOf(path));
    if (!allowed(path) || !fam || fam.name === "text" || fam.name === "data") continue;
    const text = await readText(root, path).catch(() => null);
    if (!text) continue;
    for (const m of text.matchAll(LINES)) lines.push({ path, line: lineAt(text, m.index), what: m[1] ? `deming.${m[1]}` : `/v1/${m[2]}` });
    // Tests and the root's tooling make clients the app never answers with.
    if ((TESTS.test(path) || TOOLING.test(path)) && !EVALS.test(path)) continue;
    for (const m of text.matchAll(CLIENTS)) {
      const what = m[1] ?? m[2];
      const at = m.index + m[0].lastIndexOf(what);
      if (!wrapped(text, at)) unwrapped.push({ path, line: lineAt(text, at), what: m[2] ? `genai.${what}` : what });
    }
  }
  return { lines, unwrapped };
}
