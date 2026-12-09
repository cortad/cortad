// Which outbound requests are model calls, and in which provider's shape. Decided by the path alone,
// so a self-hosted, proxied or compatible endpoint (vLLM, Ollama, LiteLLM, Azure, Groq, Fireworks,
// OpenRouter) is seen without a list. A body that turns out not to be a model call is dropped when
// it is read, off the request path.

// Checked in order: a longer ending before the shorter one it contains.
const ENDINGS = [
  ["/chat/completions", "openai.chat"],
  ["/completions", "completion"],
  ["/responses", "openai.responses"],
  ["/messages", "anthropic.messages"],
  [":generateContent", "google.generate"],
  [":streamGenerateContent", "google.generate"],
  [":rawPredict", "vertex.raw"],
  [":streamRawPredict", "vertex.raw"],
  ["/api/chat", "ollama.chat"],
  ["/api/generate", "completion"],
  ["/v2/chat", "cohere.chat"],
  ["/v1/chat", "cohere.chat"],
  ["/generate", "completion"],
  ["/generate_stream", "completion"],
];
// Bedrock's runtime: Converse and InvokeModel, whole and streamed (AWS's binary event stream).
const BEDROCK = /\/model\/[^/]+\/(converse|converse-stream|invoke|invoke-with-response-stream)$/;
// Gemini and Vertex over gRPC, as Google's own clients call them.
const GRPC = /^\/google\.(?:cloud\.aiplatform|ai\.generativelanguage)\.v1(?:beta1?|alpha)?\.(?:PredictionService|GenerativeService)\/(?:Stream)?GenerateContent$/;
// Hugging Face's hosted inference, which names the model in the path and nothing else.
const HUGGING_FACE = /(?:^|\.)api-inference\.huggingface\.co$/;

// The path of a URL or request target, without its query, read without building a URL.
export function pathOf(target) {
  let start = 0;
  const scheme = target.indexOf("://");
  if (scheme >= 0) {
    start = target.indexOf("/", scheme + 3);
    if (start < 0) return "/";
  }
  const q = target.indexOf("?", start);
  const h = target.indexOf("#", start);
  const end = q < 0 ? (h < 0 ? target.length : h) : h < 0 ? q : Math.min(q, h);
  return target.slice(start, end) || "/";
}

export function apiOf(method, path, origin = "") {
  if (method !== "POST" && method !== "post") return null;
  for (const [ending, api] of ENDINGS) if (path.endsWith(ending)) return api;
  const bedrock = BEDROCK.exec(path);
  if (bedrock) return bedrock[1].startsWith("converse") ? "bedrock.converse" : "bedrock.invoke";
  if (path.startsWith("/google.")) return GRPC.test(path) ? "google.grpc" : null;
  return path.startsWith("/models/") && HUGGING_FACE.test(hostOf(origin).split(":")[0]) ? "completion" : null;
}

// The host of an origin or URL, without any user:password@ before it.
export function hostOf(origin) {
  const at = origin.indexOf("://");
  const start = at < 0 ? 0 : at + 3;
  const slash = origin.indexOf("/", start);
  const authority = origin.slice(start, slash < 0 ? origin.length : slash);
  return authority.slice(authority.lastIndexOf("@") + 1);
}

const PROVIDERS = [
  ["openai.azure.com", "azure"], ["api.openai.com", "openai"], ["anthropic.com", "anthropic"],
  ["googleapis.com", "google"], ["groq.com", "groq"], ["fireworks.ai", "fireworks"], ["deepinfra.com", "deepinfra"],
  ["together.xyz", "together"], ["together.ai", "together"], ["openrouter.ai", "openrouter"], ["mistral.ai", "mistral"],
  ["deepseek.com", "deepseek"], ["x.ai", "xai"], ["perplexity.ai", "perplexity"], ["cohere.", "cohere"],
  ["amazonaws.com", "bedrock"], ["cerebras.ai", "cerebras"], [":11434", "ollama"],
];

export function providerOf(host, api) {
  for (const [part, name] of PROVIDERS) if (host.includes(part)) return name;
  const dot = api.indexOf(".");
  return dot < 0 ? api : api.slice(0, dot);
}

// Google and Bedrock name the model in the path, not the body.
export function modelInPath(path) {
  const m = /\/models?\/([^:]+?)(?::|\/(?:converse|invoke)|$)/.exec(path);
  return m ? decodeURIComponent(m[1]) : undefined;
}
