import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Stop } from "./api.mjs";
import { lambdaHandlers, withLambda } from "./lambda.mjs";
import { addToGo, goServicesOf } from "./golang.mjs";
import { identifyIn } from "./identify.mjs";
import { entryOf, installCommand, managerOf, servicesOf, shown, withLine } from "./project.mjs";
import { exampleGroup, pythonEntriesOf, pythonInstall, pythonManagerOf, pythonServicesOf, venvPython, withPythonLine } from "./python.mjs";
import { PY_VERSION, VERSION } from "./version.mjs";

// add: Deming in each service that calls a model, with nothing to place by hand. The package goes in
// pinned to this version with the service's own package manager, one line goes first in the file its
// server starts from, the person goes to Deming where the app reads its signed-in user, and
// .env.example names the key. Running it again changes nothing.

const EXAMPLES = [".env.example", ".env.local.example", ".env.sample", ".env.template", "example.env", ".env.dist"];
const ENV_LINES = "\n# Cortad Deming: copy the key from Cortad. Unset, nothing is captured or sent.\nCORTAD_API_KEY=\n";

export function add(root, { entry } = {}) {
  const node = servicesOf(root);
  const python = pythonServicesOf(root);
  const go = goServicesOf(root);
  if (!node.length && !python.length && !go.length) throw new Stop("noService");
  const one = node.length + python.length === 1 ? entry : undefined;
  // One service whose server cannot be found does not stop the others; it is reported with its fix.
  const attempt = (dir, run) => { try { return run(); } catch (e) { if (e instanceof Stop) return { dir: shown(root, dir), stop: e }; throw e; } };
  const done = [...node.map((dir) => attempt(dir, () => addTo(root, dir, one))), ...python.map((dir) => attempt(dir, () => addToPython(root, dir, one))), ...go.map((dir) => attempt(dir, () => addToGo(root, dir)))];
  if (done.every((d) => d.stop)) throw done[0].stop;
  return done;
}

function addTo(root, dir, chosen) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const handlers = chosen ? [] : lambdaHandlers(dir);
  if (handlers.length) return addToLambda(root, dir, pkg, handlers);
  const found = chosen ? { path: chosen, how: "--entry" } : entryOf(dir, root);
  if (!found) throw new Stop("noEntry", { dir: shown(root, dir) });
  const done = { dir: shown(root, dir), entry: join(shown(root, dir), found.path).replace(/^\.\//, ""), how: found.how, next: found.next, major: found.major, edge: found.edge };
  done.installed = install(root, dir, pkg);
  const file = join(dir, found.path);
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  const after = before !== null ? withLine(before, found.path, pkg, found.next, found.edge)
    : found.line ? `${found.line}\n${found.body}` : withLine(found.body ?? "", found.path, pkg, found.next, found.edge);
  if (after !== null) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, after);
    Object.assign(done, { edited: true, created: before === null, added: addedLines(before ?? "", after) });
  }
  const identified = identifyIn(dir);
  if (identified.length) Object.assign(done, { edited: true, added: [...(done.added ?? []), ...identified] });

  done.env = nameKey(root, dir);
  return done;
}

// The package, pinned at this version, with the service's own package manager; nothing when it is
// pinned there already.
function install(root, dir, pkg) {
  const pinned = ({ ...pkg.dependencies, ...pkg.devDependencies }).cortad;
  if (pinned === VERSION && !process.env.CORTAD_PACKAGE) return undefined;
  const [cmd, args] = installCommand(managerOf(dir, root), process.env.CORTAD_PACKAGE ?? `cortad@${VERSION}`);
  const run = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 300_000, shell: process.platform === "win32" });
  if (run.status !== 0) throw new Stop("installFailed", { command: `${cmd} ${args.join(" ")}`, reason: (run.stderr || run.stdout || run.error?.message || "").trim().split("\n").slice(-3).join(" ") });
  return `${cmd} ${args.join(" ")}`;
}

// AWS Lambda functions: each handler the project's serverless.yml or SAM template names, wrapped where
// it is exported, so every invocation is a turn sent before Lambda freezes the process.
function addToLambda(root, dir, pkg, handlers) {
  const done = { dir: shown(root, dir), entry: handlers.map((h) => join(shown(root, dir), h.path).replace(/^\.\//, "")).join(", "), how: "its Lambda handlers", lambda: true };
  done.installed = install(root, dir, pkg);
  for (const h of handlers) {
    const file = join(dir, h.path);
    const text = readFileSync(file, "utf8");
    const commonjs = /\.c[jt]s$/.test(h.path) || (/\.js$/.test(h.path) && pkg.type !== "module" && !/^\s*(?:import|export)\s/m.test(text));
    const after = withLambda(text, h.name, commonjs);
    if (after === null) { if (!text.includes(`deming.lambda(${h.name})`)) throw new Stop("noEntry", { dir: shown(root, dir) }); continue; }
    writeFileSync(file, after);
    done.edited = true;
    (done.added ??= []).push(...addedLines(text, after));
  }
  done.env = nameKey(root, dir);
  return done;
}

// The lines a file gained, so what add changed is printed rather than looked for.
function addedLines(before, after) {
  const had = new Set(before.split("\n"));
  return after.split("\n").filter((l) => l.trim() && !had.has(l));
}

// The project's own example env file, whatever it calls it.
function nameKey(root, dir) {
  for (const example of [dir, root].flatMap((at) => EXAMPLES.map((name) => join(at, name)))) {
    if (!existsSync(example)) continue;
    const text = readFileSync(example, "utf8");
    if (/^CORTAD_API_KEY=/m.test(text)) return undefined;
    writeFileSync(example, text.replace(/\n*$/, "\n") + ENV_LINES);
    return shown(root, example);
  }
  return undefined;
}

// A Python service: the package with its own manager (or into its requirements and its virtual
// environment), and `import cortad.auto` first in each file its server starts from.
function addToPython(root, dir, chosen) {
  const entries = chosen ? [{ path: chosen, how: "--entry" }] : pythonEntriesOf(dir);
  if (!entries.length) throw new Stop("noEntry", { dir: shown(root, dir) });
  const done = { dir: shown(root, dir), entry: entries.map((e) => join(shown(root, dir), e.path).replace(/^\.\//, "")).join(", "), how: entries[0].how, python: true };
  const spec = process.env.CORTAD_PY_PACKAGE ?? `cortad==${PY_VERSION}`;
  const manager = pythonManagerOf(dir);
  const group = exampleGroup(entries);
  const install = pythonInstall(manager, spec, group);
  const requirements = join(dir, "requirements.txt");
  if (install) {
    const run = spawnSync(install[0], install[1], { cwd: dir, encoding: "utf8", timeout: 300_000, shell: process.platform === "win32" });
    if (run.status !== 0) throw new Stop("installFailed", { command: `${install[0]} ${install[1].join(" ")}`, reason: (run.stderr || run.stdout || run.error?.message || "").trim().split("\n").slice(-3).join(" ") });
    done.installed = `${install[0]} ${install[1].join(" ")}`;
  } else {
    if (existsSync(requirements) && !/^cortad\b/m.test(readFileSync(requirements, "utf8"))) writeFileSync(requirements, readFileSync(requirements, "utf8").replace(/\n*$/, "\n") + `${spec}\n`);
    const python = venvPython(dir);
    if (python) {
      const run = spawnSync(python, ["-m", "pip", "install", "--quiet", spec], { cwd: dir, encoding: "utf8", timeout: 300_000 });
      if (run.status !== 0) throw new Stop("installFailed", { command: `${python} -m pip install ${spec}`, reason: (run.stderr || "").trim().split("\n").slice(-3).join(" ") });
      done.installed = `pip install ${spec}`;
    } else done.installLater = existsSync(requirements) ? "requirements.txt" : spec;
  }
  for (const e of entries) {
    const file = join(dir, e.path);
    const after = withPythonLine(existsSync(file) ? readFileSync(file, "utf8") : "");
    if (after !== null) { writeFileSync(file, after); done.edited = true; }
  }
  done.env = nameKey(root, dir);
  return done;
}
