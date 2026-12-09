import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import WS, { WebSocketServer } from "ws";
import { KEY, fake } from "./fake.mjs";

// Realtime model APIs over WebSocket, through the ws package and the global WebSocket: each answer is
// a turn of the socket's conversation, with the instructions, what was typed or said, the answer, the
// tool calls and the tokens. Audio is never kept.

let server, deming, wss, R;
const AUDIO = "QVVESU9CWVRFUw";

before(async () => {
  server = await fake();
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
  ({ deming } = await import("../js/deming.mjs"));
  wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => wss.once("listening", r));
  R = `ws://127.0.0.1:${wss.address().port}`;
  wss.on("connection", (socket, req) => {
    const gemini = req.url.includes("BidiGenerateContent");
    let answers = 0;
    socket.on("message", (raw) => {
      const e = JSON.parse(String(raw));
      const say = (o) => socket.send(JSON.stringify(o));
      if (!gemini && e.type === "response.create") {
        const text = answers++ ? "You are welcome." : "Your claim is open.";
        say({ type: "response.output_audio.delta", delta: AUDIO });
        say({ type: "response.output_text.delta", delta: text });
        say({ type: "response.done", response: { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }], usage: { input_tokens: 7, output_tokens: 4 } } });
      }
      if (gemini && e.clientContent?.turnComplete) {
        const [a, b] = answers++ ? ["You are ", "welcome."] : ["Your claim ", "is open."];
        say({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: AUDIO } }] } } });
        say({ serverContent: { modelTurn: { parts: [{ text: a }] } } });
        say({ serverContent: { modelTurn: { parts: [{ text: b }] } } });
        say({ serverContent: { turnComplete: true } });
        say({ usageMetadata: { promptTokenCount: 7, responseTokenCount: 4 } });
      }
    });
  });
});
after(async () => { wss.close(); await server.close(); });

const open = (Client, url) => new Promise((resolve, reject) => {
  const s = new Client(url);
  const done = () => resolve(s);
  if (s.on) s.on("open", done).on("error", reject); else { s.onopen = done; s.onerror = reject; }
});
const until = (s, test) => new Promise((resolve) => {
  const look = (data) => { if (test(String(data?.data ?? data))) resolve(); };
  if (s.on) s.on("message", look); else s.addEventListener("message", look);
});

async function turnsOf(run) {
  const seen = new Set(server.batches.flatMap((b) => (b.body.turns ?? []).map((t) => t.id)));
  await run();
  await new Promise((r) => setTimeout(r, 30));
  await deming.flush();
  return server.batches.flatMap((b) => b.body.turns ?? []).filter((t) => !seen.has(t.id));
}

async function openaiSession(Client) {
  const s = await open(Client, `${R}/v1/realtime?model=gpt-realtime`);
  s.send(JSON.stringify({ type: "session.update", session: { instructions: "You are the claims assistant.", tools: [{ type: "function", name: "lookup_policy" }] } }));
  s.send(JSON.stringify({ type: "input_audio_buffer.append", audio: AUDIO }));
  for (const said of ["Is my claim open?", "Thanks."]) {
    const answered = until(s, (d) => d.includes("response.done"));
    s.send(JSON.stringify({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: said }] } }));
    s.send(JSON.stringify({ type: "response.create" }));
    await answered;
  }
  s.close();
}

async function geminiSession(Client) {
  const s = await open(Client, `${R}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=x`);
  s.send(JSON.stringify({ setup: { model: "models/gemini-live", systemInstruction: { parts: [{ text: "You are the claims assistant." }] } } }));
  for (const said of ["Is my claim open?", "Thanks."]) {
    const answered = until(s, (d) => d.includes("usageMetadata"));
    s.send(JSON.stringify({ clientContent: { turns: [{ role: "user", parts: [{ text: said }] }], turnComplete: true } }));
    await answered;
  }
  s.close();
}

function assertConversation(turns, model) {
  assert.equal(turns.length, 2, "one turn per answer");
  assert.equal(turns[0].conversation, turns[1].conversation, "one conversation per socket");
  const [first, second] = turns.map((t) => t.calls[0]);
  assert.equal(first.model, model);
  assert.equal(first.output[0].content, "Your claim is open.");
  assert.deepEqual([...second.messages.slice(-3)].map((m) => [m.role, m.content]), [["user", "Is my claim open?"], ["assistant", "Your claim is open."], ["user", "Thanks."]].slice(-3));
  assert.equal(second.output[0].content, "You are welcome.");
  assert.equal(second.usage.output, 4);
  assert.ok(!JSON.stringify(turns).includes(AUDIO), "no audio is kept");
}

test("OpenAI Realtime through the ws package, Gemini Live through the global WebSocket", async () => {
  assertConversation(await turnsOf(() => openaiSession(WS)), "gpt-realtime");
  assertConversation(await turnsOf(() => geminiSession(globalThis.WebSocket)), "models/gemini-live");
});

test("OpenAI Realtime through the global WebSocket, Gemini Live through the ws package", async () => {
  assertConversation(await turnsOf(() => openaiSession(globalThis.WebSocket)), "gpt-realtime");
  assertConversation(await turnsOf(() => geminiSession(WS)), "models/gemini-live");
});

test("a realtime session opened inside deming.run carries the person and conversation it names", async () => {
  const turns = await turnsOf(() => deming.run(() => openaiSession(WS), { user: "caller-7", conversation: "call-7" }));
  assert.equal(turns.length, 2);
  for (const t of turns) {
    assert.equal(t.conversation, "call-7");
    assert.equal(t.user, createHash("sha256").update("cortad:user:caller-7").digest("hex"));
  }
});
