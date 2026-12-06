// Cortad, or this machine for a review copy. Anything else is refused, so an env var can never send
// a preview or a conversation somewhere else.
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function cortadApi(url = "https://cortad.com") {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  const ours = u.protocol === "https:" && (u.hostname === "cortad.com" || u.hostname.endsWith(".cortad.com"));
  const local = LOCAL.has(u.hostname) && (u.protocol === "http:" || u.protocol === "https:");
  return ours || local ? `${u.origin}/api` : null;
}
