import { installNet } from "./capture/net.mjs";
import { installRuntimes } from "./capture/runtimes.mjs";
import { installServer } from "./capture/server.mjs";
import { installSockets } from "./capture/socket.mjs";
import { capture } from "./state.mjs";

// import "cortad/register" (or node --import cortad/register): every model call the app makes, by any
// client, and a turn around every request its server answers, with no other line of code. Installed
// once per process, before the key is read, so an app that loads its .env afterwards is still seen;
// until CORTAD_API_KEY is set, nothing is kept or sent.

if (!capture.on) {
  capture.on = true;
  for (const [install, what] of [[installServer, "requests"], [installNet, "outbound calls"], [installSockets, "sockets"], [installRuntimes, "Bun and Deno servers"]]) {
    try { install(); } catch (e) { console.warn(`cortad: Deming could not watch this app's ${what} (${e?.message ?? e}); everything else is watched.`); }
  }
}

// Whether this process's model calls are watched. Exported so a bundler that drops imports nothing
// uses (Nitro, under Nuxt) keeps this one.
export const watching = capture.on;
