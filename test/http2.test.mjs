import assert from "node:assert/strict";
import { connect, createServer } from "node:http2";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// A model call over HTTP/2 (node:http2, as got's http2 mode and custom clients use it): its request
// and streamed answer read like any other.

let server, deming, h2, origin;

before(async () => {
  server = await fake();
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
  h2 = createServer();
  h2.on("stream", (stream, headers) => {
    let body = "";
    stream.on("data", (c) => (body += c));
    stream.on("end", () => {
      const { stream: streamed } = JSON.parse(body);
      stream.respond({ ":status": 200, "content-type": streamed ? "text/event-stream" : "application/json" });
      if (!streamed) return stream.end(JSON.stringify({ model: "gpt-h2", choices: [{ message: { role: "assistant", content: "Your claim is open." }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 4 } }));
      for (const content of ["Your claim ", "is open."]) stream.write(`data: ${JSON.stringify({ model: "gpt-h2", choices: [{ index: 0, delta: { content } }] })}\n\n`);
      stream.end("data: [DONE]\n\n");
    });
  });
  await new Promise((r) => h2.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${h2.address().port}`;
});
after(async () => { h2.close(); await server.close(); });

const post = (session, body) => new Promise((resolve) => {
  const s = session.request({ ":method": "POST", ":path": "/v1/chat/completions", "content-type": "application/json" });
  let out = "";
  s.on("data", (c) => (out += c)).on("end", () => resolve(out));
  s.end(JSON.stringify(body));
});

test("model calls over HTTP/2, whole and streamed, are read like any other", async () => {
  const session = connect(origin);
  await deming.run(async () => {
    await post(session, { model: "gpt-h2", messages: [{ role: "user", content: "Is my claim open?" }] });
    await post(session, { model: "gpt-h2", stream: true, messages: [{ role: "user", content: "Is my claim open?" }] });
  }, { conversation: "h2" });
  session.close();
  await new Promise((r) => setTimeout(r, 30));
  await deming.flush();
  const turn = server.batches.flatMap((b) => b.body.turns ?? []).find((t) => t.conversation === idDigest("conversation", "h2"));
  assert.equal(turn.calls.length, 2);
  for (const c of turn.calls) {
    assert.equal(c.model, "gpt-h2");
    assert.equal(c.host, new URL(origin).host);
    assert.equal(c.output[0].content, "Your claim is open.");
  }
});
