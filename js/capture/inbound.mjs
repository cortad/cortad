import { socketPersonOf } from "../infer.mjs";
import { Scope } from "../scope.mjs";
import { context, on } from "../state.mjs";

// Chat over sockets the app serves: each message a person sends is a turn, as a request is. Socket.IO
// is read at its own events, whichever transport carries them; any other server on the ws package, at
// its messages. What the app sends back on that socket is what the person received, until the turn's
// model calls have ended and the socket has gone quiet, or the next message's turn begins. Nothing on
// the socket is changed or held back.

const PATCHED = Symbol.for("cortad.patched");
const UPGRADE = Symbol("cortad.upgrade");
const OPEN = Symbol("cortad.turn");
const WATCHED = Symbol("cortad.watched");
const QUIET_MS = 1_000;
const MOST_BODY = 256 * 1024;
const MOST_SENT = 128 * 1024;
const decoder = new TextDecoder();

// The ws package's server: the upgrade request each socket came from, for who is on it. Socket.IO's
// own sockets (engine.io's, asked for with EIO in the query) are read at Socket.IO's events instead.
export function servers(Server) {
  const proto = Server?.prototype;
  if (typeof proto?.handleUpgrade !== "function" || Object.hasOwn(proto, PATCHED)) return;
  proto[PATCHED] = true;
  const handleUpgrade = proto.handleUpgrade;
  proto.handleUpgrade = function (req, socket, head, cb) {
    if (typeof cb !== "function") return handleUpgrade.apply(this, arguments);
    return handleUpgrade.call(this, req, socket, head, function (ws) {
      try { ws[UPGRADE] = /[?&]EIO=\d/.test(req.url ?? "") ? false : req; } catch {}
      return cb.apply(this, arguments);
    });
  };
}

// A text message on a ws socket the app serves: its listeners run once, inside a turn of their own,
// and whatever they throw reaches the app as it would have.
export function received(ws, data, listeners) {
  let scope = null;
  try {
    const size = typeof data === "string" ? data.length : ArrayBuffer.isView(data) || data instanceof ArrayBuffer ? data.byteLength : -1;
    // The message is read for its ids only once a model call makes it a turn, and never past 256 KiB.
    if (size >= 0 && ws[UPGRADE] !== false && on()) scope = turn(ws, "close", () => (size > MOST_BODY ? undefined : [textOf(data)]), () => socketPersonOf(ws[UPGRADE]));
  } catch {}
  return scope ? context.run(scope, listeners) : listeners();
}

export function sent(ws, data) {
  const scope = ws[OPEN];
  const size = typeof data === "string" ? data.length : ArrayBuffer.isView(data) ? data.byteLength : -1;
  if (!scope || size < 0 || scope.sentBytes + size > MOST_SENT) return;
  const text = textOf(data);
  keep(ws, event(json(text) ?? text));
}

// Socket.IO's server socket: each event it receives, and each it emits back.
export function socketIo(Socket) {
  const proto = Socket?.prototype;
  // The server's socket, which joins rooms; Socket.IO's client socket has events of its own too.
  if (typeof proto?.onevent !== "function" || typeof proto.join !== "function" || Object.hasOwn(proto, PATCHED)) return;
  proto[PATCHED] = true;
  const onevent = proto.onevent;
  const emit = proto.emit;
  proto.onevent = function (packet) {
    let scope = null;
    try {
      const args = Array.isArray(packet?.data) ? packet.data.slice(1) : [];
      const hand = this.handshake ?? {};
      if (on()) scope = turn(this, "disconnect", () => bodyOf(args), () => socketPersonOf(this.request ?? { headers: hand.headers ?? {} }, this.data?.user));
    } catch {}
    return scope ? context.run(scope, () => onevent.apply(this, arguments)) : onevent.apply(this, arguments);
  };
  proto.emit = function (_event, ...args) {
    try {
      const said = args.filter((a) => typeof a !== "function");
      if (this[OPEN]?.sentBytes <= MOST_SENT && said.length && !said.some(binary)) keep(this, event(said.length === 1 ? said[0] : said));
    } catch {}
    return emit.apply(this, arguments);
  };
}

// A turn for one message. The person's next message ends the turn before it, once its calls have.
// It starts watching the socket only when a model call joins it: one listener a socket, for its close.
function turn(target, closed, body, person) {
  const before = target[OPEN];
  if (before && before.calls.every((c) => c.end !== undefined)) finish(before, target);
  const scope = new Scope();
  scope.first = () => {
    const previous = target[OPEN];
    if (previous && previous !== scope) finish(previous, target);
    target[OPEN] = scope;
    Object.assign(scope, { body: body(), person, sent: [], sentBytes: 0 });
    // A call ending lets the quiet start; once closing, the turn goes as soon as its calls have ended.
    scope.settle = () => (scope.closing ? Scope.prototype.settle.call(scope) : arm(scope, target));
    if (target[WATCHED]) return;
    target[WATCHED] = true;
    target.once?.(closed, () => { if (target[OPEN]) finish(target[OPEN], target); });
  };
  return scope;
}

function keep(target, part) {
  const scope = target[OPEN];
  if (scope.ended || (scope.sentBytes += part.length) > MOST_SENT) return;
  scope.sent.push(part);
  arm(scope, target);
}

function arm(scope, target) {
  if (scope.closing || !scope.calls.every((c) => c.end !== undefined)) return;
  clearTimeout(scope.quiet);
  scope.quiet = setTimeout(() => finish(scope, target), QUIET_MS);
  scope.quiet.unref?.();
}

function finish(scope, target) {
  clearTimeout(scope.quiet);
  if (target[OPEN] === scope) target[OPEN] = null;
  scope.close({ user: scope.person(), delivered: scope.sent.length ? { type: "text/event-stream", parts: scope.sent } : undefined, body: scope.body });
}

// The first object a Socket.IO event carries, as a body to read its ids from.
function bodyOf(args) {
  const found = args.find((a) => a && typeof a === "object" && !Array.isArray(a));
  const text = found ? JSON.stringify(found) : undefined;
  return text && text.length <= MOST_BODY ? [text] : undefined;
}

const binary = (a) => ArrayBuffer.isView(a) || a instanceof ArrayBuffer;

// What the app sent, as one event of the event stream the delivered-text reader takes.
const event = (value) => `data: ${JSON.stringify(value)}\n\n`;

const textOf = (data) => (typeof data === "string" ? data : decoder.decode(data));

function json(s) {
  try { return JSON.parse(s); } catch { return null; }
}
