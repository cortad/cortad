import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { KEY, fake } from "./fake.mjs";

// Chat over a WebSocket the app serves: each message a person sends is a turn, with the conversation
// its payload names, the person the app's own check of the upgrade or Socket.IO's middleware left on
// the socket, and the words the app sent back on the socket.

let server, M;
const digest = (id) => createHash("sha256").update(`cortad:user:${id}`).digest("hex");
const jwt = (sub) => `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.sig`;
const ask = async (content) => {
  const res = await fetch(`${M}/openai/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "gpt-test", messages: [{ role: "user", content }] }) });
  return (await res.json()).choices[0].message.content;
};

before(async () => {
  server = await fake();
  M = server.origin;
  process.env.CORTAD_URL = server.origin;
  process.env.CORTAD_API_KEY = KEY;
  await import("../js/register.mjs");
});
after(() => server.close());

async function turnsOf(conversation) {
  await new Promise((r) => setTimeout(r, 1_300));
  const { deming } = await import("../js/deming.mjs");
  await deming.flush();
  return server.batches.flatMap((b) => b.body.turns ?? []).filter((t) => t.conversation === conversation);
}

test("ws: a turn per message, the person the app's check of the upgrade left on its request", async () => {
  const { WebSocketServer, WebSocket } = await import("ws");
  const http = createServer();
  const wss = new WebSocketServer({ noServer: true });
  http.on("upgrade", (req, socket, head) => {
    req.user = { id: "u_ws" };
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  wss.on("connection", (socket) => socket.on("message", async (data) => {
    const { conversationId, message } = JSON.parse(data);
    const answer = await ask(message);
    for (const word of answer.split(/(?<= )/)) socket.send(JSON.stringify({ type: "token", text: word }));
    socket.send(JSON.stringify({ type: "done" }));
  }));
  await new Promise((r) => http.listen(0, "127.0.0.1", r));
  const client = new WebSocket(`ws://127.0.0.1:${http.address().port}/chat?token=${jwt("u_someone_else")}`);
  await new Promise((r) => client.once("open", r));
  for (const message of ["Is my claim open?", "When will it be paid?"]) {
    const done = new Promise((r) => client.on("message", (d) => JSON.parse(d).type === "done" && r()));
    client.send(JSON.stringify({ conversationId: "conv-ws-1", message }));
    await done;
  }
  const turns = await turnsOf("conv-ws-1");
  client.close();
  wss.close();
  http.close();
  assert.equal(turns.length, 2);
  for (const t of turns) {
    assert.equal(t.user, digest("u_ws"));
    assert.equal(t.calls.length, 1);
    assert.equal(t.delivered.text, "Your claim is open.");
  }
});

for (const transports of [["websocket"], ["polling", "websocket"], ["polling"]]) test(`Socket.IO over ${transports.join(" then ")}: a turn per event, the person its middleware verified`, async () => {
  const { Server } = await import("socket.io");
  const { io } = await import("socket.io-client");
  const http = createServer();
  const sio = new Server(http);
  sio.use((socket, next) => { socket.data.user = { id: "u_sio" }; next(); });
  sio.on("connection", (socket) => socket.on("chat", async ({ conversationId, message }) => {
    socket.emit("answer", { conversationId, text: await ask(message) });
  }));
  await new Promise((r) => http.listen(0, "127.0.0.1", r));
  const client = io(`http://127.0.0.1:${http.address().port}`, { transports, upgrade: transports.length > 1, auth: { token: jwt("u_someone_else"), userId: "u_claimed" } });
  for (const message of ["Is my claim open?", "When will it be paid?"]) {
    await new Promise((r) => { client.once("answer", r); client.emit("chat", { conversationId: `conv-sio-${transports}`, message }); });
  }
  const turns = await turnsOf(`conv-sio-${transports}`);
  client.close();
  sio.close();
  assert.equal(turns.length, 2);
  for (const t of turns) {
    assert.equal(t.user, digest("u_sio"));
    assert.equal(t.user_source, "request");
    assert.equal(t.delivered.text, "Your claim is open.");
  }
});

test("fifteen messages on one socket: one listener of Cortad's on it, however many turns", async () => {
  const { WebSocketServer, WebSocket } = await import("ws");
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  let socket, baseline;
  wss.on("connection", (s) => {
    socket = s;
    baseline = s.listenerCount("close");
    s.on("message", async (data) => s.send(JSON.stringify({ text: await ask(JSON.parse(data).message) })));
  });
  await new Promise((r) => http.listen(0, "127.0.0.1", r));
  const client = new WebSocket(`ws://127.0.0.1:${http.address().port}`);
  await new Promise((r) => client.once("open", r));
  for (let i = 0; i < 15; i++) {
    const answered = new Promise((r) => client.once("message", r));
    client.send(JSON.stringify({ conversationId: "conv-many", message: `Question ${i}` }));
    await answered;
  }
  assert.equal(socket.listenerCount("close"), baseline + 1);
  const turns = await turnsOf("conv-many");
  client.close();
  wss.close();
  http.close();
  assert.equal(turns.length, 15);
});
