package cortad

import (
	"encoding/json"
	"regexp"
	"strings"
)

// Which outbound requests are model calls: a POST whose path ends as a model API's does, decided as
// the npm package decides (js/capture/match.mjs), so a compatible, proxied or self-hosted endpoint is
// seen without a list. test/fixtures/paths.json holds the cases every runtime is tested on.
var endings = []string{
	"/completions", "/responses", "/messages", ":generateContent", ":streamGenerateContent",
	":rawPredict", ":streamRawPredict", "/api/chat", "/api/generate", "/v2/chat", "/v1/chat",
	"/generate", "/generate_stream",
}

var (
	bedrock     = regexp.MustCompile(`/model/[^/]+/(?:converse|converse-stream|invoke|invoke-with-response-stream)$`)
	huggingFace = regexp.MustCompile(`(?:^|\.)api-inference\.huggingface\.co$`)
)

func isModel(path, host string) bool {
	for _, e := range endings {
		if strings.HasSuffix(path, e) {
			return true
		}
	}
	if strings.Contains(path, "/model/") && bedrock.MatchString(path) {
		return true
	}
	if !strings.HasPrefix(path, "/models/") {
		return false
	}
	if i := strings.LastIndexByte(host, ':'); i >= 0 && !strings.Contains(host[i:], "]") {
		host = host[:i]
	}
	return huggingFace.MatchString(host)
}

// modelBody is a request body a model API reads, as Cortad's reader decides (js/capture/read.mjs): a
// JSON object with what a provider is asked, and on a path ending /messages, Anthropic's messages and
// max_tokens, which no chat or mail API's message has. test/fixtures/bodies.json holds the cases.
func modelBody(path string, body []byte) bool {
	var v map[string]json.RawMessage
	if json.Unmarshal(body, &v) != nil {
		return false
	}
	is := func(key string, kinds string) bool {
		raw := v[key]
		return len(raw) > 0 && strings.IndexByte(kinds, raw[0]) >= 0
	}
	if strings.HasSuffix(path, "/messages") {
		return is("messages", "[") && is("max_tokens", "0123456789")
	}
	return is("messages", "[") || is("contents", "[") || is("input", `"[`) || is("prompt", `"[`) ||
		is("inputs", `"`) || is("inputText", `"`) || is("message", `"`)
}
