// require("cortad/register") from CommonJS. Node 22.12 and newer load the ES module synchronously, so
// the app's next line already runs watched. An older Node cannot, and then Deming stays off rather
// than stopping the app.
try {
  module.exports = require("./register.mjs");
} catch (e) {
  if (e?.code !== "ERR_REQUIRE_ESM" && e?.code !== "ERR_REQUIRE_ASYNC_MODULE") throw e;
  console.warn("cortad: this version of Node cannot load cortad with require, so Deming is off. Node 22.12 or newer runs it.");
  module.exports = { watching: false };
}
