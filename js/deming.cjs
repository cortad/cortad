// require("cortad") from CommonJS: the same module the ES import gives, on Node 22.12 and newer. An
// older Node cannot load it, and then every call does nothing rather than stopping the app.
try {
  module.exports = require("./deming.mjs");
} catch (e) {
  if (e?.code !== "ERR_REQUIRE_ESM" && e?.code !== "ERR_REQUIRE_ASYNC_MODULE") throw e;
  console.warn("cortad: this version of Node cannot load cortad with require, so Deming is off. Node 22.12 or newer runs it.");
  const idle = () => ({ id: "", end() {} });
  const pass = (x) => x;
  module.exports = {
    deming: {
      begin: idle, wrap: pass, context() {}, run: (fn) => fn(), handler: pass, signal() {}, identify() {}, hide() {}, otlp: () => null,
      ids: { onStart() {}, onEnd() {}, forceFlush: () => Promise.resolve(), shutdown: () => Promise.resolve() },
      flush: () => Promise.resolve(),
    },
  };
}
