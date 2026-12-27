import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DIR, Stop, post, readSession, writePrivate } from "./api.mjs";
import { KINDS } from "./describe.mjs";
import { mask } from "./masking.mjs";
import { LIMITS } from "./rules.mjs";

// send: the preview as the agent left it, checked for shape and for secrets again, in one request.

export async function readPreview(root) {
  const raw = await readFile(join(root, DIR, "deming.json"), "utf8").catch(() => null);
  if (raw === null) throw new Stop("noPreview");
  if (Buffer.byteLength(raw) > LIMITS.previewBytes * 2) throw new Stop("tooBig");
  let preview;
  try { preview = JSON.parse(raw); } catch (e) { throw new Stop("invalid", { reason: e.message }); }
  const problem = invalid(preview);
  if (problem) throw new Stop("invalid", { reason: problem });
  return preview;
}

function invalid(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return "it must be one JSON object";
  if (p.about !== undefined && typeof p.about !== "string") return "about must be text";
  if (!Array.isArray(p.entries)) return "entries must be a list";
  for (const [n, e] of p.entries.entries()) {
    const at = `entry ${n + 1}`;
    if (!e || typeof e !== "object" || Array.isArray(e)) return `${at} must be an object`;
    if (typeof e.text !== "string" || !/\S/.test(e.text)) return `${at} needs its text`;
    if (e.kinds !== undefined && !(Array.isArray(e.kinds) && e.kinds.every((k) => KINDS.includes(k)))) return `${at}: kinds are ${KINDS.join(", ")}`;
    if (e.path !== undefined && typeof e.path !== "string") return `${at}: path must be text`;
    if (e.lines !== undefined && !(Array.isArray(e.lines) && e.lines.length === 2 && e.lines.every(Number.isInteger) && e.lines[0] >= 1 && e.lines[0] <= e.lines[1])) return `${at}: lines must be [first, last]`;
  }
  return null;
}

// An agent may have added or edited entries: a value shaped like a secret anywhere stops the send.
export function secretsIn(preview) {
  const held = [];
  if (typeof preview.about === "string") for (const f of mask(preview.about).found) held.push({ where: "about", name: f.name });
  preview.entries.forEach((e, n) => {
    for (const f of mask(e.text).found) {
      const line = Array.isArray(e.lines) ? `:${e.lines[0] + f.line}` : "";
      held.push({ where: `${e.id ?? `entry ${n + 1}`} ${e.path ?? ""}${line}`.trim(), name: f.name });
    }
  });
  return held;
}

// The product's own domain, as a person would type it: a scheme, a path or a "www." does not count.
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export function siteOf(given) {
  const host = String(given).trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0].replace(/^www\./, "");
  if (!DOMAIN.test(host)) throw new Stop("site", { site: given });
  return host;
}

// site: the product's own domain where describe read another; it goes with the preview and stays in it.
export async function send(root, { site } = {}) {
  const session = await readSession(root);
  const preview = await readPreview(root);
  if (site !== undefined) {
    preview.site = siteOf(site);
    await writePrivate(root, "deming.json", `${JSON.stringify(preview, null, 2)}\n`);
  }
  const held = secretsIn(preview);
  if (held.length) throw new Stop("secrets", { held });
  return post(session.api, "/v1/setup/describe", preview, session.session);
}
