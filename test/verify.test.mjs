import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { writePrivate } from "../js/api.mjs";
import { identifyIn } from "../js/identify.mjs";
import { VERSION } from "../js/version.mjs";
import { verify } from "../js/verify.mjs";

// A NextAuth v4 route add gave the identify line, under a typecheck that fails in that route: verify
// stops on it as add's own error, not the project's.
test("verify fails on a typecheck error in a file add gave the identify line", async () => {
  const root = mkdtempSync(join(tmpdir(), "cortad-verify-"));
  const files = {
    "package.json": JSON.stringify({ name: "app", type: "module", dependencies: { cortad: VERSION } }),
    "tsconfig.json": "{}",
    "server.js": 'import "cortad/register";\n',
    "app/api/chat/route.ts": 'import { getServerSession } from "next-auth";\n\nexport async function GET() {\n  const session = await getServerSession(authOptions);\n  return Response.json(session);\n}\n',
    "node_modules/.bin/tsc": "#!/bin/sh\necho \"app/api/chat/route.ts(5,3): error TS2339: Property 'id' does not exist on type 'Session[\\\"user\\\"]'.\"\nexit 2\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text, { mode: path.includes(".bin/") ? 0o755 : 0o644 });
  }
  symlinkSync(new URL("..", import.meta.url).pathname, join(root, "node_modules/cortad"), "dir");
  assert.deepEqual(identifyIn(root), ["app/api/chat/route.ts: deming.identify(session?.user?.email);"]);
  await writePrivate(root, "session.json", JSON.stringify({ api: "http://127.0.0.1:9/api", session: "ss_test", expires: "2099-01-01T00:00:00Z" }));
  await assert.rejects(verify(root), (e) => e.key === "typecheckFailed" && e.vars.lines.includes("app/api/chat/route.ts"));
});
