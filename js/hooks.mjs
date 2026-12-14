// deming.wrap: the client handed in, its model calls watched as they happen. The SDK's own method
// runs and its own return value goes back to the app; watching only reads what passes through.
// Methods are replaced on this one client, never on a class or a module, so the SDK's helpers
// (parse, stream, runTools, chats) that call create on the same client are watched too.

const WRAPPED = Symbol.for("cortad.wrapped");
const now = () => performance.timeOrigin + performance.now();
const warned = new Set();
const AI_SETTINGS = ["maxOutputTokens", "temperature", "topP", "topK", "presencePenalty", "frequencyPenalty", "stopSequences", "seed", "toolChoice", "providerOptions"];
let aiRegistered = false;

export function warnOnce(key, text) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`cortad: ${text}`);
}

export function hook(client, track) {
  if (!client || (typeof client !== "object" && typeof client !== "function")) return client;
  if (typeof client.generateText === "function") return aiSdk(client, track);
  const host = URL.canParse(client.baseURL) ? new URL(client.baseURL).host : undefined;
  if (client.chat?.completions || client.responses) {
    patch(client.chat?.completions, "create", { provider: "openai", host, api: "openai.chat" }, stainless, track);
    patch(client.responses, "create", { provider: "openai", host, api: "openai.responses" }, stainless, track);
  } else if (client.messages) {
    for (const resource of [client.messages, client.beta?.messages]) patch(resource, "create", { provider: "anthropic", host, api: "anthropic.messages" }, stainless, track);
  } else if (client.models?.generateContent) {
    patch(client.models, "generateContent", { provider: "google", api: "google.generate" }, settled, track);
    patch(client.models, "generateContentStream", { provider: "google", api: "google.generate" }, streamed, track);
  } else {
    warnOnce("client", "deming.wrap does not know this client, so its calls are not captured.");
  }
  return client;
}

function patch(resource, name, about, watch, track) {
  const original = resource?.[name];
  if (typeof original !== "function" || original[WRAPPED]) return;
  const wrapped = function (params, ...rest) {
    const call = track({ ...about, params: snapshot(params) });
    let out;
    try {
      out = original.call(this, params, ...rest);
    } catch (e) {
      call?.done(e);
      throw e;
    }
    if (!call) return out;
    try { return watch(out, call); } catch { return out; }
  };
  wrapped[WRAPPED] = true;
  resource[name] = wrapped;
}

// The arrays an app keeps appending to are copied, so the call keeps the messages it was sent.
function snapshot(params) {
  if (!params || typeof params !== "object") return params;
  const copy = { ...params };
  for (const k of ["messages", "input", "contents"]) if (Array.isArray(copy[k])) copy[k] = [...copy[k]];
  return copy;
}

// OpenAI and Anthropic return a lazy promise that parses the body only when the app asks, and their
// helpers chain new promises onto it. The hook sits in the parse step and in each link of the chain,
// so a body the app never reads is never read here either.
function stainless(promise, call) {
  if (typeof promise?.parseResponse !== "function") return promise;
  const parse = promise.parseResponse;
  promise.parseResponse = async function (...args) {
    let value;
    try {
      value = await parse.apply(this, args);
    } catch (e) {
      call.done(e);
      throw e;
    }
    return seen(value, call);
  };
  const unwrap = promise._thenUnwrap;
  if (typeof unwrap === "function") {
    promise._thenUnwrap = function (transform, ...rest) {
      return stainless(unwrap.call(this, (value, ...a) => transform(seen(value, call), ...a), ...rest), call);
    };
  }
  if (typeof promise.responsePromise?.then === "function") {
    promise.responsePromise = promise.responsePromise.then(undefined, (e) => { call.done(e); throw e; });
  }
  return promise;
}

// The response as the SDK parsed it, taken once; a stream is followed as the app reads it.
function seen(value, call) {
  if (call.seen) return value;
  call.seen = true;
  if (typeof value?.iterator === "function" && Symbol.asyncIterator in value) {
    const iterate = value.iterator;
    value.iterator = function (...a) { return relay(iterate.apply(this, a), call); };
  } else {
    call.result = value;
    call.done();
  }
  return value;
}

function settled(promise, call) {
  return Promise.resolve(promise).then((value) => { call.result = value; call.done(); return value; }, (e) => { call.done(e); throw e; });
}

function streamed(promise, call) {
  return Promise.resolve(promise).then((source) => relay(source, call), (e) => { call.done(e); throw e; });
}

// Yields exactly what the source yields; a consumer that stops early stops the source as before.
async function* relay(source, call) {
  call.chunks = [];
  try {
    for (;;) {
      const step = await source.next();
      if (step.done) return step.value;
      call.first ??= now();
      call.chunks.push(step.value);
      yield step.value;
    }
  } catch (e) {
    call.done(e);
    throw e;
  } finally {
    call.done();
    await source.return?.();
  }
}

// The AI SDK has its own telemetry registry from version 7; Deming joins it.
function aiSdk(ai, track) {
  if (typeof ai.registerTelemetry !== "function") {
    warnOnce("ai", "this AI SDK version has no telemetry registry; send its OpenTelemetry spans to Cortad instead (https://cortad.com/skill.md).");
    return ai;
  }
  if (!aiRegistered) {
    aiRegistered = true;
    ai.registerTelemetry(aiTelemetry(track));
  }
  return ai;
}

function aiTelemetry(track) {
  const open = new Map();
  const close = (id, fill) => {
    const call = open.get(id);
    if (!call) return;
    open.delete(id);
    fill(call);
  };
  return {
    onLanguageModelCallStart(e) {
      const settings = Object.fromEntries(AI_SETTINGS.filter((k) => e[k] !== undefined).map((k) => [k, e[k]]));
      const call = track({ provider: e.provider, api: "ai", params: { model: e.modelId, instructions: e.instructions, messages: e.messages?.slice(), tools: e.tools, settings } });
      if (call) open.set(e.callId, call);
    },
    onLanguageModelCallEnd(e) {
      close(e.callId, (call) => {
        call.result = { content: e.content, usage: e.usage, finishReason: e.finishReason };
        call.done();
      });
    },
    onStepError(e) {
      close(e.callId, (call) => call.done(e.error));
    },
  };
}
