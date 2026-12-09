import axios from "axios";
import express from "express";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fake } from "./fake.mjs";

// The register line with no key: the app answers exactly as before and nothing is kept or sent.

test("with no CORTAD_API_KEY nothing is kept or sent, and the app answers as before", async () => {
  const server = await fake();
  delete process.env.CORTAD_API_KEY;
  process.env.CORTAD_URL = server.origin;
  await import("../js/register.mjs");
  const { deming } = await import("../js/deming.mjs");
  const routes = express();
  routes.post("/chat", async (req, res) => {
    const { data } = await axios.post(`${server.origin}/openai/v1/chat/completions`, { model: "gpt-test", messages: [{ role: "user", content: "q" }] });
    res.json(data.choices[0].message);
  });
  const app = await new Promise((r) => { const s = routes.listen(0, "127.0.0.1", () => r(s)); });
  const answer = await (await fetch(`http://127.0.0.1:${app.address().port}/chat`, { method: "POST" })).json();
  await deming.flush();
  assert.deepEqual(answer, { role: "assistant", content: "Your claim is open." });
  assert.equal(server.batches.filter((b) => b.url.startsWith("/api/v1/turns")).length, 0);
  app.close();
  await server.close();
});
