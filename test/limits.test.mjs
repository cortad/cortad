import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { KEY, fake } from "./fake.mjs";

// The edges of a turn: a person who leaves mid-answer, and an answer bigger than a call may hold.

let server, deming, model, app;
const MB = 1024 * 1024;

before(async () => {
  server = await fake();
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
  // A model that answers slowly, word by word, or with one huge answer.
  model = createServer((req, res) => {
    req.resume();
    req.on("end", async () => {
      if (req.url.includes("huge")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ model: "gpt-huge", choices: [{ message: { role: "assistant", content: "x".repeat(6 * MB) } }] }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const word of ["Your ", "claim ", "is ", "open."]) {
        res.write(`data: ${JSON.stringify({ model: "gpt-slow", choices: [{ index: 0, delta: { content: word } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 40));
      }
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((r) => model.listen(0, "127.0.0.1", r));
  const M = `http://127.0.0.1:${model.address().port}`;
  app = createServer((req, res) => {
    req.resume();
    req.on("end", async () => {
      const kind = req.url.slice(1);
      const answer = await fetch(`${M}/${kind}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: `gpt-${kind}`, stream: kind === "slow", messages: [{ role: "user", content: "Is my claim open?" }] }) });
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (kind !== "slow") { await answer.arrayBuffer(); return res.end(`data: ${JSON.stringify({ text: "done" })}\n\n`); }
      for await (const chunk of answer.body) res.write(chunk);
      res.end();
    });
  });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
});
after(async () => { app.close(); model.close(); await server.close(); });

async function turnOf(run) {
  const seen = new Set(server.batches.flatMap((b) => (b.body.turns ?? []).map((t) => t.id)));
  await run();
  await new Promise((r) => setTimeout(r, 300));
  await deming.flush();
  return server.batches.flatMap((b) => b.body.turns ?? []).filter((t) => !seen.has(t.id));
}

test("a person who leaves mid-answer: the turn is marked aborted, and the model's whole answer is kept", async () => {
  const [turn, ...rest] = await turnOf(async () => {
    const stop = new AbortController();
    const res = await fetch(`http://127.0.0.1:${app.address().port}/slow`, { method: "POST", signal: stop.signal });
    const reader = res.body.getReader();
    await reader.read();
    stop.abort();
    await reader.read().catch(() => {});
  });
  assert.equal(rest.length, 0);
  assert.equal(turn.aborted, true);
  assert.equal(turn.calls[0].output[0].content, "Your claim is open.");
});

test("an answer bigger than a call may hold: the call is kept without it, and the next call is whole", async () => {
  const turns = await turnOf(async () => {
    await fetch(`http://127.0.0.1:${app.address().port}/huge`, { method: "POST" }).then((r) => r.text());
    await fetch(`http://127.0.0.1:${app.address().port}/slow`, { method: "POST" }).then((r) => r.text());
  });
  const huge = turns.find((t) => t.calls[0].model === "gpt-huge");
  assert.ok(huge, "the huge call's turn arrived");
  assert.ok(JSON.stringify(huge).length < 2 * MB, "without the answer it could not hold");
  const slow = turns.find((t) => t !== huge);
  assert.equal(slow.calls[0].output[0].content, "Your claim is open.");
});
