import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect, createServer } from "node:http2";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// Gemini over gRPC through Google's own client (@google-ai/generativelanguage on grpc-js), and Vertex's
// numbering over a bare HTTP/2 stream. Every message on the wire was encoded by Google's published
// protobuf definitions (test/fixtures/grpc.json), so the reader is checked against them, not itself.

const require = createRequire(import.meta.url);
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/grpc.json", import.meta.url)));
const frame = (hex) => {
  const body = Buffer.from(hex, "hex");
  const head = Buffer.alloc(5);
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
};

let server, deming, h2, port, refuse = false;

before(async () => {
  server = await fake();
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
  h2 = createServer();
  h2.on("stream", (stream, headers) => {
    const path = headers[":path"];
    const api = path.includes(".aiplatform.") ? fixtures.vertex : fixtures.gemini;
    stream.resume();
    stream.on("end", () => {
      if (refuse) return stream.respond({ ":status": 200, "content-type": "application/grpc", "grpc-status": "8", "grpc-message": "Quota%20exceeded" }, { endStream: true });
      stream.respond({ ":status": 200, "content-type": "application/grpc" }, { waitForTrailers: true });
      stream.on("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0" }));
      for (const answer of path.endsWith("/StreamGenerateContent") ? api.stream : [api.response]) stream.write(frame(answer));
      stream.end();
    });
  });
  await new Promise((r) => h2.listen(0, "127.0.0.1", r));
  port = h2.address().port;
});
after(async () => { h2.close(); await server.close(); });

async function turnOf(conversation, fn) {
  await deming.run(fn, { conversation });
  await new Promise((r) => setTimeout(r, 30));
  await deming.flush();
  return server.batches.flatMap((b) => b.body.turns ?? []).find((t) => t.conversation === idDigest("conversation", conversation));
}

test("Gemini over gRPC, whole, streamed and refused, through Google's own client", async () => {
  const { v1beta } = require("@google-ai/generativelanguage");
  const { grpc } = require("google-gax");
  const client = new v1beta.GenerativeServiceClient({ apiEndpoint: "127.0.0.1", port, sslCreds: grpc.credentials.createInsecure() });
  const request = {
    model: "models/gemini-2.0-flash",
    systemInstruction: { parts: [{ text: "You are a claims assistant." }] },
    contents: [{ role: "user", parts: [{ text: "Is my claim open?" }] }],
    generationConfig: { temperature: 0.5, maxOutputTokens: 64 },
  };
  const turn = await turnOf("grpc-gemini", async () => {
    await client.generateContent(request);
    for await (const _ of client.streamGenerateContent(request));
    refuse = true;
    await client.generateContent(request).catch(() => {});
    refuse = false;
  });
  await client.close();
  assert.equal(turn.calls.length, 3);
  const [whole, streamed, refused] = turn.calls;
  for (const c of [whole, streamed]) {
    assert.equal(c.provider, "google");
    assert.equal(c.model, "gemini-2.0-flash-001");
    assert.equal(c.output[0].parts[0].text, "Your claim is open.");
    assert.deepEqual(c.usage, { input: 12, output: 5 });
    assert.equal(c.settings.temperature, 0.5);
  }
  assert.deepEqual(whole.messages, [{ role: "system", content: { parts: [{ text: "You are a claims assistant." }] } }, { role: "user", parts: [{ text: "Is my claim open?" }] }]);
  assert.equal(streamed.prior, 2);
  assert.equal(refused.error.message, "Quota exceeded");
});

test("Vertex over gRPC: function calls, their results and inline images, streamed", async () => {
  const session = connect(`http://127.0.0.1:${port}`);
  const turn = await turnOf("grpc-vertex", () => new Promise((resolve, reject) => {
    const s = session.request({ ":method": "POST", ":path": "/google.cloud.aiplatform.v1.PredictionService/StreamGenerateContent", "content-type": "application/grpc", te: "trailers" });
    s.on("error", reject).resume().on("end", resolve);
    s.end(frame(fixtures.vertex.request));
  }));
  session.close();
  const [call] = turn.calls;
  assert.equal(call.model, "gemini-2.0-flash-001");
  assert.equal(call.output[0].parts[0].text, "Your claim is open.");
  assert.deepEqual(call.tools, [{ functionDeclarations: [{ name: "lookup_claim", description: "Find a claim by its id." }] }]);
  const parts = call.messages.flatMap((m) => m.parts ?? []);
  assert.deepEqual(parts.find((p) => p.functionCall).functionCall.args, { id: "C-12", deep: { n: 2.5, ok: true, list: [1, "a", null] } });
  assert.deepEqual(parts.find((p) => p.functionResponse).functionResponse.response, { status: "open" });
  assert.equal(parts.find((p) => p.inlineData).inlineData.data, "[inline 3 KB]");
});
