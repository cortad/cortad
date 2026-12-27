"""Which outbound requests are model calls, and in which provider's shape, as js/capture/match.mjs.
Decided by the path alone, so a self-hosted, proxied or compatible endpoint (vLLM, Ollama, LiteLLM,
Azure, Groq, Fireworks, OpenRouter) is seen without a list. A body that turns out not to be a model
call is dropped when it is read, off the request path."""

import re
from urllib.parse import unquote

# Checked in order: a longer ending before the shorter one it contains.
_ENDINGS = (
    ("/chat/completions", "openai.chat"),
    ("/completions", "completion"),
    ("/responses", "openai.responses"),
    ("/messages", "anthropic.messages"),
    (":generateContent", "google.generate"),
    (":streamGenerateContent", "google.generate"),
    (":rawPredict", "vertex.raw"),
    (":streamRawPredict", "vertex.raw"),
    ("/api/chat", "ollama.chat"),
    ("/api/generate", "completion"),
    ("/v2/chat", "cohere.chat"),
    ("/v1/chat", "cohere.chat"),
    ("/generate", "completion"),
    ("/generate_stream", "completion"),
)
# Bedrock's runtime: Converse and InvokeModel, whole and streamed (AWS's binary event stream).
_BEDROCK = re.compile(r"/model/[^/]+/(converse|converse-stream|invoke|invoke-with-response-stream)\Z")
# Gemini and Vertex over gRPC, as Google's own clients call them.
_GRPC = re.compile(r"/google\.(?:cloud\.aiplatform|ai\.generativelanguage)\.v1(?:beta1?|alpha)?\.(?:PredictionService|GenerativeService)/(?:Stream)?GenerateContent\Z")
# Hugging Face's hosted inference, which names the model in the path and nothing else.
_HUGGING_FACE = re.compile(r"(?:^|\.)api-inference\.huggingface\.co\Z")
_PROVIDERS = (
    ("openai.azure.com", "azure"), ("api.openai.com", "openai"), ("anthropic.com", "anthropic"),
    ("googleapis.com", "google"), ("groq.com", "groq"), ("fireworks.ai", "fireworks"), ("deepinfra.com", "deepinfra"),
    ("together.xyz", "together"), ("together.ai", "together"), ("openrouter.ai", "openrouter"), ("mistral.ai", "mistral"),
    ("deepseek.com", "deepseek"), ("x.ai", "xai"), ("perplexity.ai", "perplexity"), ("cohere.", "cohere"),
    ("amazonaws.com", "bedrock"), ("cerebras.ai", "cerebras"), (":11434", "ollama"),
)
_MODEL = re.compile(r"/models?/([^:]+?)(?::|/(?:converse|invoke)|\Z)")


def path_of(target):
    """The path of a URL or request target, without its query, read without parsing the URL."""
    start = 0
    scheme = target.find("://")
    if scheme >= 0:
        start = target.find("/", scheme + 3)
        if start < 0:
            return "/"
    ends = [i for i in (target.find("?", start), target.find("#", start)) if i >= 0]
    return target[start:min(ends) if ends else len(target)] or "/"


def host_of(url):
    """The host and port of an origin or URL. Any user and password in it stay behind."""
    at = url.find("://")
    start = 0 if at < 0 else at + 3
    slash = url.find("/", start)
    return url[start:len(url) if slash < 0 else slash].rpartition("@")[2]


def api_of(method, path, origin=""):
    if method not in ("POST", "post"):
        return None
    for ending, api in _ENDINGS:
        if path.endswith(ending):
            return api
    bedrock = _BEDROCK.search(path)
    if bedrock is not None:
        return "bedrock.converse" if bedrock.group(1).startswith("converse") else "bedrock.invoke"
    if path.startswith("/google."):
        return "google.grpc" if _GRPC.match(path) else None
    if path.startswith("/models/") and _HUGGING_FACE.search(host_of(origin).split(":")[0]):
        return "completion"
    return None


def provider_of(host, api):
    for part, name in _PROVIDERS:
        if part in host:
            return name
    return api.split(".", 1)[0]


def model_in_path(path):
    """Google, Bedrock, Vertex and Hugging Face name the model in the path, not the body."""
    m = _MODEL.search(path)
    return unquote(m.group(1)) if m else None
