package cortad

import (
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
