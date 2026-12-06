import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { describe } from "../js/describe.mjs";
import { messageOf } from "../js/history.mjs";
import { mask } from "../js/masking.mjs";

// describe in Node and in Python read the same rules.json and must write the same deming.json,
// byte for byte, on every fixture project.

const FIXTURES = new URL("../fixtures/", import.meta.url).pathname;
const PYTHON = new URL("../python/", import.meta.url).pathname;
const script = `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.describe import describe
sys.stdout.write(json.dumps(describe(sys.argv[2])["preview"], indent=2, ensure_ascii=False) + "\\n")`;

for (const name of readdirSync(FIXTURES)) {
  test(`${name}: Node and Python write the same preview`, async () => {
    const root = `${FIXTURES}${name}`;
    const node = `${JSON.stringify((await describe(root)).preview, null, 2)}\n`;
    const python = execFileSync("python3", ["-I", "-c", script, PYTHON, root], { encoding: "utf8" });
    assert.equal(python, node);
  });
}

test("Cortad's own keys, setup codes and traces tokens are masked, in Node and in Python alike", () => {
  const text = [
    `const ingest = "ct_ing_Fx7Q2m9Ka1b2c3d4e5f6g7h8i9j0k1l2";`,
    `headers: { Authorization: "Bearer ct_trc_Fx7Q2m9K.${"ab12".repeat(16)}" }`,
    "npx -y cortad describe ct_set_Q2M9XDK7abcdefgh",
  ].join("\n");
  const node = mask(text);
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.masking import mask
text, found = mask(sys.argv[2])
sys.stdout.write(json.dumps({"text": text, "found": found}))`, PYTHON, text], { encoding: "utf8" }));
  assert.deepEqual(python, node);
  assert.doesNotMatch(node.text, /ct_(ing|trc|set)_/);
  assert.deepEqual(node.found.map((f) => f.line), [0, 1, 2]);
});

test("an export line reads as the same message, or as none, in Node and in Python", () => {
  const lines = [
    '{"conversation": "c_1", "user": "u_42", "role": "user", "text": "My claim was denied.", "at": "2026-11-30T10:04:00Z"}',
    '{"conversation": 7, "role": "assistant", "text": "Let me look.", "at": "2026-12-01 09:00:00.123456+05:30"}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": "2026-12-01T09:00:00-0700"}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": "2026-12-01 09:00"}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": 1765015200000}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": 1765015200000.0}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": "2026-02-30 09:00:00Z"}',
    '{"conversation": "c_2", "role": "user", "text": "Hi", "at": "1969-12-31T23:59:59Z"}',
    '{"conversation": "c_2", "role": "tool", "text": "{}", "at": "2026-12-01T09:00:00Z"}',
    '{"conversation": "", "role": "user", "text": "Hi", "at": "2026-12-01T09:00:00Z"}',
    '{"conversation": true, "role": "user", "text": "Hi", "at": "2026-12-01T09:00:00Z"}',
    '{"conversation": "c_2", "role": "user", "text": "  ", "at": "2026-12-01T09:00:00Z"}',
    "[1, 2]",
    "not json",
  ];
  const node = lines.map(messageOf);
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", `import json, sys
sys.path.insert(0, sys.argv[1])
from cortad.history import message_of
sys.stdout.write(json.dumps([message_of(l) for l in json.loads(sys.argv[2])]))`, PYTHON, JSON.stringify(lines)], { encoding: "utf8" }));
  assert.deepEqual(python, node);
  assert.deepEqual(node.map((m) => m?.at ?? null), [
    "2026-11-30T10:04:00.000Z", "2026-12-01T03:30:00.123Z", "2026-12-01T16:00:00.000Z", "2026-12-01T09:00:00.000Z",
    "2025-12-06T10:00:00.000Z", "2025-12-06T10:00:00.000Z", null, null, null, null, null, null, null, null,
  ]);
});
