import { apiOf, providerOf } from "./capture/match.mjs";
import { encode } from "./encode.mjs";
import { beside } from "./people.mjs";
import { scrub } from "./pii.mjs";
import { shape } from "./shapes.mjs";
import { digests } from "./wire.mjs";

// A turn from Cortad's Go, Ruby, Java, .NET and PHP runtimes, which keep each model call's request
// and response as the bytes that crossed the network and leave reading them to Cortad's server. Read
// here by the code this package reads its own calls with, into the turn it would have sent. Its words
// were masked in the app, its person is already a digest, and it is masked again on the way out, all
// but the traits identify was given.

export async function fromRaw(raw) {
  const calls = [];
  for (const c of raw.calls ?? []) {
    const api = apiOf("POST", c.path, c.host);
    if (!api) continue;
    calls.push({
      api, host: c.host, path: c.path, provider: providerOf(c.host, api),
      start: c.start, first: c.first ?? undefined, end: c.end ?? undefined, error: c.error ?? undefined,
      http: { sent: [c.sent ?? ""], got: [c.got ?? ""], status: c.status, type: c.type ?? undefined },
    });
  }
  const s = shape({
    id: raw.id, conversation: raw.conversation ?? undefined, conversation_source: raw.conversation_source,
    user: raw.user ?? undefined, user_source: raw.user_source, start: raw.start, finish: raw.end ?? undefined,
    status: raw.status, aborted: raw.aborted, error: raw.error ?? undefined, release: raw.release ?? undefined, visit: raw.visit ?? undefined, properties: raw.properties ?? undefined,
    delivered: raw.delivered?.text ? { type: raw.delivered.type ?? "", parts: [raw.delivered.text] } : undefined,
    spans: raw.steps, calls, auto: true,
  });
  if (s.gists) {
    s.links = await digests(s.gists.links);
    s.answers = await digests(s.gists.answers);
    delete s.gists;
  }
  s.traits = beside(raw.traits, raw.properties);
  return JSON.parse(encode(s, scrub));
}
