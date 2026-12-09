import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// AWS Lambda functions in a project: the handlers serverless.yml or a SAM template names, and the edit
// that wraps each in deming.lambda so every invocation is a turn sent before the process freezes.

const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const SOURCES = [".ts", ".mts", ".js", ".mjs", ".cjs"];

// "src/chat.main" or "app.lambdaHandler": the file without its extension, then the export.
export function lambdaHandlers(dir) {
  const named = [
    ...[...read(join(dir, "serverless.yml")).matchAll(/^\s*handler:\s*["']?([\w./-]+)\.(\w+)["']?\s*$/gm), ...read(join(dir, "serverless.yaml")).matchAll(/^\s*handler:\s*["']?([\w./-]+)\.(\w+)["']?\s*$/gm)].map((m) => ({ file: m[1], name: m[2], base: "" })),
    ...samHandlers(read(join(dir, "template.yaml")) || read(join(dir, "template.yml"))),
  ];
  return named.flatMap(({ file, name, base }) => {
    const path = SOURCES.map((x) => join(base, file + x)).find((p) => existsSync(join(dir, p)));
    return path ? [{ path, name }] : [];
  });
}

// A SAM template's functions: each Handler with the CodeUri beside it.
function samHandlers(text) {
  const out = [];
  for (const block of text.split(/\n(?=\s{2,4}\w+:\s*\n\s+Type:\s*AWS::Serverless::Function)/)) {
    const handler = /^\s*Handler:\s*["']?([\w./-]+)\.(\w+)["']?\s*$/m.exec(block);
    if (!handler) continue;
    const uri = /^\s*CodeUri:\s*["']?([\w./-]+?)\/?["']?\s*$/m.exec(block)?.[1] ?? "";
    out.push({ file: handler[1], name: handler[2], base: uri });
  }
  return out;
}

// The handler wrapped where it is exported, in the file's own module system, with the register line
// first so its model calls are seen. Null when it is wrapped already or its export is not recognised.
export function withLambda(text, name, commonjs) {
  if (text.includes(`deming.lambda(${name})`)) return null;
  const esmConst = new RegExp(`^export\\s+const\\s+${name}\\b`, "m");
  const esmFunction = new RegExp(`^export\\s+(?:async\\s+)?function\\s+${name}\\b`, "m");
  const cjs = new RegExp(`(?:module\\.)?exports\\.${name}\\s*=|module\\.exports\\s*=\\s*\\{[^}]*\\b${name}\\b`);
  let body;
  if (!commonjs && esmConst.test(text)) body = `${text.replace(esmConst, `export let ${name}`)}\n${name} = deming.lambda(${name});\n`;
  else if (!commonjs && esmFunction.test(text)) body = `${text}\n${name} = deming.lambda(${name});\n`;
  else if (cjs.test(text)) body = `${text}\nmodule.exports.${name} = deming.lambda(module.exports.${name});\n`;
  else return null;
  const head = commonjs ? `require("cortad/register");\nconst { deming } = require("cortad");\n` : `import "cortad/register";\nimport { deming } from "cortad";\n`;
  return head + body.replace(/\n{3,}/g, "\n\n");
}
