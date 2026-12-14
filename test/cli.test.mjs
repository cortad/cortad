import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test as nodeTest } from "node:test";
import { KEY, fake, idDigest } from "./fake.mjs";

// The three commands as an agent runs them, against a local stand-in for Cortad.

const PYTHON = new URL("../python", import.meta.url).pathname;
const RUNNERS = {
  node: [process.execPath, new URL("../js/cli.mjs", import.meta.url).pathname],
  python: ["python3", "-P", "-m", "cortad"],
};
let server;
before(async () => { server = await fake(); });
after(() => server.close());

for (const [name, [bin, ...head]] of Object.entries(RUNNERS)) {
let root;
const env = (url) => ({ ...process.env, CORTAD_URL: url, ...(name === "python" ? { PYTHONPATH: PYTHON } : {}) });
const run = (...args) => new Promise((resolve) => {
  execFile(bin, [...head, ...args], { cwd: root, env: env(server.origin) }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
});
const test = (title, fn) => nodeTest(`${name}: ${title}`, fn);
nodeTest(`${name}: a fresh copy of a fixture project`, async () => {
  root = await mkdtemp(join(tmpdir(), `cortad-cli-${name}-`));
  await cp(new URL("../fixtures/express-openai", import.meta.url).pathname, root, { recursive: true });
  // Tooling beside the app: a one-off script that calls a model and a report a run wrote.
  await mkdir(join(root, "scripts"), { recursive: true });
  await mkdir(join(root, "runs"), { recursive: true });
  await writeFile(join(root, "scripts/backfill.js"), 'const OpenAI = require("openai");\nconst c = new OpenAI();\nc.chat.completions.create({ model: "gpt-4o", messages: [{ role: "system", content: "Summarise the old tickets." }] });\n');
  await writeFile(join(root, "runs/audit.md"), "# System prompt audit\nYou are a helpful assistant. Always answer politely.\n");
});

test("describe: a preview on disk, private, and nothing sent but the code", async () => {
  const { code, stdout } = await run("describe", "k7q2m9xd");
  assert.equal(code, 0, stdout);
  assert.match(stdout, /Nothing has been sent/);
  assert.match(stdout, /next: (npx -y|uvx) cortad@\d+\.\d+\.\d+ send/);
  const preview = JSON.parse(await readFile(join(root, ".cortad/deming.json"), "utf8"));
  assert.ok(preview.entries.length > 0);
  assert.deepEqual(preview.entries.filter((e) => /^(scripts|runs)\//.test(e.path)), []);
  assert.equal((await stat(join(root, ".cortad/session.json"))).mode & 0o777, 0o600);
  assert.equal(await readFile(join(root, ".cortad/.gitignore"), "utf8"), "*\n");
  const sent = server.batches.filter((b) => b.url.startsWith("/api/v1/setup/"));
  assert.deepEqual(sent.at(-1).body, { code: "K7Q2M9XD" });
});

test("send: the edited preview goes, and the reply points to step 2", async () => {
  const path = join(root, ".cortad/deming.json");
  const preview = JSON.parse(await readFile(path, "utf8"));
  preview.entries = preview.entries.slice(0, 1);
  await writeFile(path, JSON.stringify(preview));
  const { code, stdout } = await run("send");
  assert.equal(code, 0, stdout);
  assert.match(stdout, /skill\.md#step-2/);
  const describe = server.batches.findLast((b) => b.url === "/api/v1/setup/describe");
  assert.equal(describe.auth, "Bearer ss_test");
  assert.equal(describe.body.entries.length, 1);
});

test("send refuses a preview that holds a secret, and names it", async () => {
  const path = join(root, ".cortad/deming.json");
  const preview = JSON.parse(await readFile(path, "utf8"));
  preview.entries[0].text += `\nconst key = "sk-ant-api03-${"a1B2c3D4e5".repeat(9)}";`;
  await writeFile(path, JSON.stringify(preview));
  const before = server.batches.length;
  const { code, stderr } = await run("send");
  assert.equal(code, 1);
  assert.match(stderr, /Nothing was sent/);
  assert.equal(server.batches.length, before);
});

test("verify: no Deming lines yet, then the lines found and a sample turn delivered", async () => {
  assert.match((await run("verify")).stderr, /found no Deming lines/);
  const server_js = join(root, "src/server.js");
  const text = await readFile(server_js, "utf8");
  await writeFile(server_js, `const { deming } = require("cortad");\n${text}\nconst turn = deming.begin({ user, conversation, input });\nturn.end(reply);\n`);
  const { code, stdout } = await run("verify");
  assert.equal(code, 0, stdout);
  assert.match(stdout, /src\/server\.js:\d+ {2}deming\.begin/);
  assert.match(stdout, /not wrapped yet[^\n]*\n {2}src\/server\.js:\d+ {2}OpenAI\n/);
  assert.doesNotMatch(stdout, /scripts\/backfill/);
  // Wrapped across lines, or made first and wrapped by name, a client is wrapped; a Gemini client made bare is not.
  await writeFile(join(root, "src/clients.js"), 'const a = deming.wrap(\n    new Anthropic({ apiKey: process.env.KEY }),\n);\nconst g = new Groq();\ndeming.wrap(g);\n');
  await writeFile(join(root, "src/gen.py"), "from google import genai\nclient = genai.Client()\n");
  const unwrapped = (await run("verify")).stdout.split("not wrapped yet")[1] ?? "";
  assert.doesNotMatch(unwrapped, /src\/clients\.js/);
  assert.match(unwrapped, /src\/gen\.py:2 {2}genai\.Client/);
  const sample = server.batches.findLast((b) => b.url === "/api/v1/setup/verify");
  assert.equal(sample.auth, "Bearer ss_test");
  assert.equal(sample.gzip, true);
  assert.equal(sample.body.turns.length, 1);
  const [turn] = sample.body.turns;
  assert.match(turn.user, /^[0-9a-f]{64}$/, "the sample's person goes as a digest, as any turn's does");
  assert.match(turn.conversation, /^[0-9a-f]{64}$/, "and its conversation");
  assert.notEqual(turn.user, turn.conversation);
  // An app whose sign-in Deming reads on its own is not asked for an identify line.
  assert.match(stdout, /Identify users, only where the app signs people in some way Deming does not read on its own\..* Passport, .* Django auth, .* Spring Security\. Leave this one out for those/);
});

test("replay: the page tag for this account, asked for the app's address when one is given", async () => {
  const { code, stdout } = await run("replay", "https://app.example.com");
  assert.equal(code, 0, stdout);
  assert.match(stdout, /^<script src="https:\/\/b\.cortad\.com\/i\/cortad\.js" data-key="ct_pub_test" async><\/script>\nAdd this tag once to the shared HTML of the app/);
  const asked = server.batches.findLast((b) => b.url === "/api/v1/setup/replay");
  assert.deepEqual([asked.auth, asked.body], ["Bearer ss_test", { site: "https://app.example.com" }]);
});

test("replay: an address without its scheme is the https one; --help and a word that is no address ask Cortad nothing", async () => {
  await run("replay", "corrsy.example.com/chat");
  assert.deepEqual(server.batches.findLast((b) => b.url === "/api/v1/setup/replay").body, { site: "https://corrsy.example.com" });
  const before = server.batches.length;
  const help = await run("replay", "--help");
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^usage: /);
  const wrong = await run("replay", "localhost:3000");
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /replay needs the address people open the app at, such as https:\/\/app\.example\.com\. A local address such as localhost will not work\./);
  assert.equal(server.batches.length, before, "nothing was sent");
});

test("send-history: a preview sends nothing; the send carries digests and masked words, and stops once the account takes no more", async () => {
  const lines = [
    { conversation: "c_1", user: "u_42", role: "user", text: `My claim was denied. My key is sk-ant-api03-${"a1B2c3D4e5".repeat(4)}`, at: "2026-11-30T10:04:00Z" },
    { conversation: "c_1", role: "assistant", text: "I can look into that.", at: "2026-11-30T10:04:05Z" },
    { conversation: "c_2", user: "u_7", role: "user", text: "Is my claim open?", at: "2026-12-01 09:00:00+00" },
  ].map((l) => JSON.stringify(l)).join("\n");
  const pipe = (command, arg, extra = {}) => new Promise((resolve) => {
    const child = execFile(bin, [...head, command, arg], { cwd: root, env: { ...env(server.origin), CORTAD_API_KEY: "", ...extra } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
    child.stdin.end(`${lines}\nnot a message\n`);
  });
  const before = server.batches.length;
  const preview = await pipe("send-history", "--preview");
  assert.equal(preview.code, 0, preview.stderr);
  assert.match(preview.stdout, /^3 messages across 2 conversations, from 2026-11-30 to 2026-12-01\. Nothing has been sent\./);
  assert.match(preview.stdout, /1 value resembling a key or password was masked\.\n1 line was left out because it was not a message\./);
  assert.match(preview.stdout, /user {6}My claim was denied\. My key is \[masked\]/);
  assert.equal(server.batches.length, before);

  const keyless = await pipe("send-history", "k7q2m9xd");
  assert.equal(keyless.code, 1);
  assert.match(keyless.stderr, /with the app's key in CORTAD_API_KEY/);
  assert.equal(server.batches.length, before, "nothing leaves without the key that hashes its ids");

  const { code, stdout, stderr } = await pipe("send-history", "k7q2m9xd", { CORTAD_API_KEY: KEY });
  assert.equal(code, 0, stderr);
  assert.match(stdout, /Cortad received 2 past conversations\./);
  const part = server.batches.findLast((b) => b.url === "/api/v1/history");
  assert.equal(part.auth, "Bearer ss_test");
  assert.deepEqual(part.body.conversations.map((c) => [c.id, c.user, c.messages.length]), [
    [idDigest("conversation", "c_1"), idDigest("user", "u_42"), 2],
    [idDigest("conversation", "c_2"), idDigest("user", "u_7"), 1],
  ]);
  assert.doesNotMatch(JSON.stringify(part.body), /sk-ant|u_42|c_1/);
  assert.equal(part.body.conversations[1].messages[0].at, "2026-12-01T09:00:00.000Z");
});

test("send-history with CORTAD_MASK masks every past message for health, in the preview and in the send", async () => {
  const lines = [
    { conversation: "c_9", user: "u_9", role: "user", text: "Hi, my name is Ana Ruiz, DOB 03/14/1950, MRN: 12345678.", at: "2026-11-30T10:04:00Z" },
    { conversation: "c_9", role: "assistant", text: "Thanks Ana, I found your chart.", at: "2026-11-30T10:04:05Z" },
  ].map((l) => JSON.stringify(l)).join("\n");
  const pipe = (arg, mask) => new Promise((resolve) => {
    const child = execFile(bin, [...head, "send-history", arg], { cwd: root, env: { ...env(server.origin), CORTAD_API_KEY: KEY, CORTAD_MASK: mask } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
    child.stdin.end(`${lines}\n`);
  });
  const preview = await pipe("--preview", "health");
  assert.equal(preview.code, 0, preview.stderr);
  assert.match(preview.stdout, /user {6}Hi, my name is \[redacted:name\], DOB \[redacted:date\], MRN: \[redacted:mrn\]\./);
  assert.match(preview.stdout, /4 personal or health identifiers were masked \(CORTAD_MASK\)\./);

  const sent = await pipe("k7q2m9xd", " Helth ");
  assert.equal(sent.code, 0, sent.stderr);
  assert.match(sent.stderr, /CORTAD_MASK is set but is not "health", so health masking is on anyway/);
  const part = server.batches.findLast((b) => b.url === "/api/v1/history");
  assert.deepEqual(part.body.conversations[0].messages.map((m) => m.text), ["Hi, my name is [redacted:name], DOB [redacted:date], MRN: [redacted:mrn].", "Thanks [redacted:name], I found your chart."]);
});

test("an expired code and a host that is not Cortad stop with one plain line", async () => {
  assert.match((await run("describe", "EXPZRED2")).stderr, /expired/);
  const elsewhere = await new Promise((resolve) => execFile(bin, [...head, "describe", "K7Q2M9XD"], { cwd: root, env: env("https://cortad.com.evil.example") }, (e, o, err) => resolve(err)));
  assert.match(elsewhere, /it is not Cortad/);
});
}

nodeTest("send --site reads the product's own domain however it is typed, and refuses what is not one", async () => {
  const { siteOf } = await import("../js/send.mjs");
  assert.equal(siteOf("https://www.Chat.Vercel.ai/app?x=1"), "chat.vercel.ai");
  assert.equal(siteOf("claims.example.co.uk"), "claims.example.co.uk");
  assert.throws(() => siteOf("localhost"), /site/);
  assert.throws(() => siteOf("not a site"), /site/);
});
