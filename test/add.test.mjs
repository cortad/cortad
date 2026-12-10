import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { add } from "../js/add.mjs";
import { writePrivate } from "../js/api.mjs";
import { describe } from "../js/describe.mjs";
import { remove } from "../js/remove.mjs";
import { PY_VERSION, VERSION } from "../js/version.mjs";

// add and remove on copies of the fixtures: one line in, in the file's own style, and out again.

async function copyOf(name, edit) {
  const root = mkdtempSync(join(tmpdir(), `cortad-${name}-`));
  cpSync(new URL(`../fixtures/${name}/`, import.meta.url).pathname, root, { recursive: true });
  edit?.(root);
  await writePrivate(root, "deming.json", JSON.stringify((await describe(root)).preview));
  return root;
}

test("an Express service gets the register line first in the file its start script runs, in that file's style", async () => {
  const root = await copyOf("express-openai", (r) => {
    const pkg = JSON.parse(readFileSync(join(r, "package.json"), "utf8"));
    writeFileSync(join(r, "package.json"), JSON.stringify({ ...pkg, scripts: { start: "node src/server.js" }, dependencies: { ...pkg.dependencies, cortad: VERSION } }));
    writeFileSync(join(r, ".env.example"), "OPENAI_API_KEY=\n");
  });
  const [done, ...rest] = add(root);
  assert.equal(rest.length, 0);
  assert.equal(done.entry, "src/server.js");
  assert.equal(done.how, "the start script");
  assert.equal(done.installed, undefined, "already pinned at this version, so nothing is installed");
  const first = readFileSync(join(root, "src/server.js"), "utf8").split("\n")[0];
  assert.match(first, /^(?:import ["']cortad\/register["']|require\(["']cortad\/register["']\));?$/);
  assert.match(readFileSync(join(root, ".env.example"), "utf8"), /^CORTAD_API_KEY=$/m);
  assert.deepEqual(add(root).map((d) => d.edited), [undefined], "running it again changes nothing");
});

test("a FastAPI service gets `import cortad.auto` in the module that builds the app, and remove takes it all out again", async () => {
  const root = await copyOf("fastapi-anthropic", (r) => writeFileSync(join(r, "app/main.py"), '"""The booking API."""\nfrom __future__ import annotations\nfrom fastapi import FastAPI\napp = FastAPI()\n'));
  const [done] = add(root);
  assert.equal(done.entry, "app/main.py");
  assert.equal(done.installLater, "requirements.txt");
  assert.match(readFileSync(join(root, "requirements.txt"), "utf8"), new RegExp(`^cortad==${PY_VERSION.replace(/\./g, "\\.")}$`, "m"));
  assert.deepEqual(readFileSync(join(root, "app/main.py"), "utf8").split("\n").slice(0, 3), ['"""The booking API."""', "from __future__ import annotations", "import cortad.auto  # noqa: F401  # isort: skip"]);
  const out = await remove(root);
  assert.deepEqual(out.edited, ["app/main.py"]);
  assert.doesNotMatch(readFileSync(join(root, "requirements.txt"), "utf8"), /cortad/);
  assert.doesNotMatch(readFileSync(join(root, "app/main.py"), "utf8"), /cortad/);
  assert.equal(existsSync(join(root, ".cortad")), false);
});

test("an AWS Lambda project gets each handler its SAM template names wrapped, sent before Lambda freezes", async () => {
  const root = mkdtempSync(join(tmpdir(), "cortad-sam-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "claims", type: "module", dependencies: { "@aws-sdk/client-bedrock-runtime": "3.0.0", cortad: VERSION } }));
  writeFileSync(join(root, "template.yaml"), "Resources:\n  ChatFunction:\n    Type: AWS::Serverless::Function\n    Properties:\n      CodeUri: src/\n      Handler: chat.handler\n      Runtime: nodejs22.x\n");
  cpSync(new URL("../fixtures/express-openai/src", import.meta.url).pathname, join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/chat.mjs"), 'import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";\nexport const handler = async (event) => {\n  return { statusCode: 200, body: "ok" };\n};\n');
  await writePrivate(root, "deming.json", JSON.stringify({ version: 1, entries: [{ id: "e1", kinds: ["model"], path: "src/chat.mjs", lines: [1, 1], text: "BedrockRuntimeClient" }], picked: {} }));
  const [done] = add(root);
  assert.equal(done.lambda, true);
  assert.equal(done.entry, "src/chat.mjs");
  const text = readFileSync(join(root, "src/chat.mjs"), "utf8");
  assert.match(text, /^import "cortad\/register";\nimport \{ deming \} from "cortad";\n/);
  assert.match(text, /export let handler = async/);
  assert.match(text, /\nhandler = deming\.lambda\(handler\);\n$/);
  assert.deepEqual(add(root).map((d) => d.edited), [undefined], "running it again changes nothing");
});

// A framework whose server is its own command: the line goes in the file that framework loads when its
// server starts, written when the app has none, and remove leaves the app as it was.
async function project(name, files) {
  const root = mkdtempSync(join(tmpdir(), `cortad-${name}-`));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === "string" ? text : JSON.stringify(text));
  }
  await writePrivate(root, "deming.json", JSON.stringify((await describe(root)).preview));
  return root;
}
const CALL = 'import OpenAI from "openai";\nconst openai = new OpenAI();\nexport async function answer(message) {\n  return openai.chat.completions.create({ model: "gpt-4o", messages: [{ role: "user", content: message }] });\n}\n';
const manifest = (deps) => ({ name: "app", private: true, type: "module", dependencies: { openai: "6.0.0", cortad: VERSION, ...deps } });

test("SvelteKit, Nuxt, Astro and React Router each get the line where their server loads it, and lose it on remove", async (t) => {
  // An npm that only succeeds, so remove's uninstall never reaches a registry.
  const bin = mkdtempSync(join(tmpdir(), "cortad-bin-"));
  writeFileSync(join(bin, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
  const cases = [
    ["sveltekit", { "package.json": manifest({ "@sveltejs/kit": "3.0.0" }), "src/routes/api/chat/+server.js": CALL }, "src/hooks.server.js", "SvelteKit's server hooks", 'import "cortad/register";\n'],
    ["nuxt", { "package.json": manifest({ nuxt: "4.0.0" }), "tsconfig.json": "{}", "server/api/chat.post.ts": CALL }, "server/plugins/cortad.ts", "a Nuxt server plugin", 'import { watching } from "cortad/register";\n\n// Nitro leaves out an import nothing uses.\nexport default () => watching;\n'],
    ["astro", { "package.json": manifest({ astro: "5.0.0" }), "src/pages/api/chat.js": CALL, "src/middleware.js": "export const onRequest = (context, next) => next();\n" }, "src/middleware.js", "Astro's middleware", 'import "cortad/register";\nexport const onRequest = (context, next) => next();\n'],
    ["react-router", { "package.json": manifest({ "@react-router/dev": "7.0.0", "@react-router/node": "7.0.0", isbot: "5.0.0", "react-dom": "19.0.0" }), "app/routes/chat.js": CALL, "node_modules/@react-router/dev/dist/config/defaults/entry.server.node.jsx": 'import { ServerRouter } from "react-router";\n\nexport default function handleRequest() {}\n' }, "app/entry.server.jsx", "React Router's server entry", 'import "cortad/register";\nimport { ServerRouter } from "react-router";\n\nexport default function handleRequest() {}\n'],
  ];
  for (const [name, files, entry, how, text] of cases) {
    const root = await project(name, files);
    const before = existsSync(join(root, entry)) ? readFileSync(join(root, entry), "utf8") : null;
    const [done] = add(root);
    assert.equal(done.entry, entry, name);
    assert.equal(done.how, how, name);
    assert.equal(readFileSync(join(root, entry), "utf8"), text, name);
    await remove(root);
    assert.equal(existsSync(join(root, entry)) ? readFileSync(join(root, entry), "utf8") : null, before, `${name}: as it was before add`);
  }
});

test("a React Router app that does not run on Node is never given Node's server entry", async () => {
  const root = await project("react-router-edge", { "package.json": manifest({ "@react-router/dev": "7.0.0", "@react-router/cloudflare": "7.0.0" }), "app/routes/chat.js": CALL, "node_modules/@react-router/dev/dist/config/defaults/entry.server.node.jsx": "export default function handleRequest() {}\n" });
  assert.throws(() => add(root), /noEntry/);
  assert.equal(existsSync(join(root, "app/entry.server.jsx")), false);
});

test("a library's example app gets the package in the example's own group, and remove takes it from there", async (t) => {
  // A poetry that writes down what it was asked, so the test reads the commands add and remove ran.
  const bin = mkdtempSync(join(tmpdir(), "cortad-bin-"));
  const said = join(bin, "said");
  writeFileSync(join(bin, "poetry"), `#!/bin/sh\necho "$@" >> ${said}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
  const pyproject = '[tool.poetry]\nname = "assistant"\n\n[tool.poetry.dependencies]\npython = "^3.10"\n\n[tool.poetry.group.example.dependencies]\ndjango = "^5"\n';
  const root = await project("library", {
    "pyproject.toml": pyproject,
    "assistant/models.py": 'from openai import OpenAI\nclient = OpenAI()\ndef answer(q):\n    return client.chat.completions.create(model="gpt-4o", messages=[{"role": "user", "content": q}])\n',
    "manage.py": "",
    "example/example/wsgi.py": "from django.core.wsgi import get_wsgi_application\napplication = get_wsgi_application()\n",
  });
  add(root);
  assert.match(readFileSync(said, "utf8"), /^add --group example cortad==/m);
  writeFileSync(join(root, "pyproject.toml"), `${pyproject}cortad = "${PY_VERSION}"\n`);
  await remove(root);
  assert.match(readFileSync(said, "utf8"), /^remove --group example cortad$/m);
});

test("a Go service gets the blank import in the main that serves, the module pinned, and cortad.Client() handed to each client that makes its own HTTP client", async () => {
  const root = await copyOf("go-server");
  process.env.CORTAD_GO_LOCAL = new URL("../go", import.meta.url).pathname;
  try {
    const [done, ...rest] = add(root);
    assert.equal(rest.length, 0);
    assert.equal(done.entry, "main.go", "the main that calls ListenAndServe, not cmd/tool");
    assert.match(readFileSync(join(root, "main.go"), "utf8"), /^\t_ "github\.com\/cortad\/cortad\/go\/auto"$/m);
    assert.doesNotMatch(readFileSync(join(root, "cmd/tool/main.go"), "utf8"), /cortad/);
    assert.match(readFileSync(join(root, "go.mod"), "utf8"), /replace github\.com\/cortad\/cortad\/go => /);
    const llm = readFileSync(join(root, "llm.go"), "utf8");
    assert.match(llm, /openai\.NewClient\(option\.WithHTTPClient\(cortad\.Client\(\)\), option\.WithAPIKey\("sk-test"\)\)/);
    assert.match(llm, /^\tcortad "github\.com\/cortad\/cortad\/go"$/m);
    assert.deepEqual(done.clients, [], "every client add can wire is wired");
    assert.ok(done.added.includes("llm.go: option.WithHTTPClient(cortad.Client())"), done.added.join("\n"));
    const { goDetached } = await import("../js/golang.mjs");
    assert.deepEqual(goDetached(root).map((c) => [c.path, c.line, c.what]), [["llm.go", 15, "context.Background()"]], "a handler's call with a context of its own is named");
    assert.deepEqual(add(root).map((d) => d.edited), [undefined], "running it again changes nothing");
  } finally {
    delete process.env.CORTAD_GO_LOCAL;
  }
});

test("Go clients the app builds itself are named too: go-openai's NewClient and a bare http.Client, and one already watched is not", async () => {
  const { goClients } = await import("../js/golang.mjs");
  const dir = mkdtempSync(join(tmpdir(), "cortad-go-clients-"));
  writeFileSync(join(dir, "go.mod"), "module example.com/bot\n\ngo 1.22\n");
  writeFileSync(join(dir, "bot.go"), 'package main\n\nimport (\n\t"net/http"\n\n\topenai "github.com/sashabaranov/go-openai"\n)\n\nvar client = openai.NewClient("sk")\nvar hc = &http.Client{}\nvar watched = &http.Client{Transport: cortad.Transport(nil)}\n');
  assert.deepEqual(goClients(dir).map((c) => [c.line, c.what, c.ok]), [[9, "openai.NewClient", false], [10, "&http.Client", false], [11, "&http.Client", true]]);
});

test("verify names a handler's own context only where it reaches a model call", async () => {
  const { goDetached } = await import("../js/golang.mjs");
  const dir = mkdtempSync(join(tmpdir(), "cortad-go-detached-"));
  writeFileSync(join(dir, "go.mod"), "module example.com/bot\n\ngo 1.22\n");
  writeFileSync(join(dir, "bot.go"), [
    "package main",
    "",
    'import (\n\t"context"\n\t"database/sql"\n\t"net/http"\n\t"time"\n\n\t"github.com/anthropics/anthropic-sdk-go"\n)',
    "",
    "var client = anthropic.NewClient()",
    "var db *sql.DB",
    "",
    "func history(w http.ResponseWriter, r *http.Request) {",
    "\tctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)",
    "\tdefer cancel()",
    '\tdb.QueryContext(ctx, "select 1")',
    "\tclient.Messages.New(r.Context(), anthropic.MessageNewParams{})",
    "}",
    "",
    "func chat(w http.ResponseWriter, r *http.Request) {",
    "\tctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)",
    "\tdefer cancel()",
    "\tclient.Messages.New(ctx, anthropic.MessageNewParams{})",
    "}",
    "",
    "func summary(w http.ResponseWriter, r *http.Request) {",
    "\tclient.Messages.New(context.TODO(), anthropic.MessageNewParams{})",
    "}",
    "",
  ].join("\n"));
  assert.deepEqual(goDetached(dir).map((c) => [c.line, c.what]), [[23, "context.Background()"], [29, "context.TODO()"]]);
});

test("where the app reads its signed-in user from a sign-in library, add names that person to Deming right after", async () => {
  const { identifyIn } = await import("../js/identify.mjs");
  const dir = mkdtempSync(join(tmpdir(), "cortad-identify-"));
  mkdirSync(join(dir, "app/api/chat"), { recursive: true });
  const route = 'import { auth } from "@/auth";\nimport { streamText } from "ai";\n\nexport async function POST(req: Request) {\n  const session = await auth();\n  return streamText({ prompt: "hi" }).toDataStreamResponse();\n}\n';
  writeFileSync(join(dir, "app/api/chat/route.ts"), route);
  writeFileSync(join(dir, "app/page.tsx"), '"use client";\nimport { useChat } from "ai/react";\nconst session = await auth();\n');
  assert.deepEqual(identifyIn(dir), ["app/api/chat/route.ts: deming.identify(session?.user?.id ?? session?.user?.email);"]);
  const after = readFileSync(join(dir, "app/api/chat/route.ts"), "utf8");
  assert.match(after, /^import \{ deming \} from "cortad";$/m);
  assert.match(after, /const session = await auth\(\);\n {2}deming\.identify\(session\?\.user\?\.id \?\? session\?\.user\?\.email\);\n/);
  assert.doesNotMatch(readFileSync(join(dir, "app/page.tsx"), "utf8"), /deming/, "a client component is left alone");
  assert.deepEqual(identifyIn(dir), [], "running it again changes nothing");
  const { withoutIdentify } = await import("../js/identify.mjs");
  assert.equal(withoutIdentify(after), route, "remove takes out exactly what add put in");
});

test("the identify line add puts in reads only fields the sign-in library's own types have", async () => {
  const { withIdentify, withoutIdentify } = await import("../js/identify.mjs");
  const route = (imports, read) => `${imports}\n\nexport async function POST() {\n  ${read}\n  return new Response("ok");\n}\n`;
  const cases = [
    ['import { auth } from "@/auth";', "const session = await auth();", "deming.identify(session?.user?.id ?? session?.user?.email);"],
    ['import { getServerSession } from "next-auth";', "const session = await getServerSession(authOptions);", "deming.identify(session?.user?.email);"],
    ['import { getServerSession } from "next-auth/next";', "const session = await getServerSession(authOptions);", "deming.identify(session?.user?.email);"],
    ['import { auth } from "@clerk/nextjs/server";', "const a = await auth();", "deming.identify(a.userId);"],
    ['import { auth } from "@clerk/nextjs/server";', "const { userId } = await auth();", "deming.identify(userId);"],
    ['import { currentUser } from "@clerk/nextjs/server";', "const user = await currentUser();", "deming.identify(user?.id);"],
    ['import { auth } from "~/lib/auth";', "const session = await auth.api.getSession({ headers: req.headers });", "deming.identify(session?.user?.id);"],
  ];
  for (const [imports, read, line] of cases) {
    const before = route(imports, read);
    const after = withIdentify(before);
    assert.ok(after?.includes(`  ${read}\n  ${line}\n`), `${imports}\n${after}`);
    assert.equal(withoutIdentify(after), before, `remove takes it out again: ${imports}`);
  }
  for (const imports of ['import { getServerSession } from "@/lib/session";', 'import { auth } from "some-auth";', 'import { auth } from "next-auth";']) {
    assert.equal(withIdentify(route(imports, "const session = await auth();\n  const s = await getServerSession();")), null, `a read from a library add does not know is left alone: ${imports}`);
  }
});
