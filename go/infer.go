package cortad

import (
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
)

// Who is talking and in which conversation, read from what the request carried, as the npm package
// reads it (js/infer.mjs). A person comes from Identify, or from the header the app's own gateway sets
// when CORTAD_USER_HEADER names it: nothing else a client sends names anyone. That header sent more
// than once names no one, as a gateway that appends leaves the client's copy ahead of its own. The
// body was kept only for the conversation and is never sent.

const mostID = 200

var (
	conversationKeys = []string{"conversationId", "conversation_id", "sessionId", "session_id", "chatId", "chat_id", "threadId", "thread_id", "convoId", "convo_id"}
	inPath           = regexp.MustCompile(`/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|$)`)
	visitID          = regexp.MustCompile(`^[0-9a-f-]{8,64}$`)
)

func inferRequest(t *turn, r *http.Request, userHeader string) {
	body := map[string]any{}
	if b := t.body.take(); len(b) > 0 {
		var v any
		if json.Unmarshal(b, &v) == nil {
			if m, ok := v.(map[string]any); ok {
				body = m
			}
		}
	}
	if t.user == "" && userHeader != "" {
		if v := r.Header.Values(userHeader); len(v) == 1 && idOK(v[0]) {
			t.user, t.userSource = v[0], "header"
		}
	}
	if t.conversation == "" {
		t.conversation, t.conversationSource = conversationOf(r, body)
	}
	if v := r.Header.Get("X-Cortad-Visit"); visitID.MatchString(v) {
		t.visit = v
	} else if c, err := r.Cookie("cortad_visit"); err == nil && visitID.MatchString(c.Value) {
		t.visit = c.Value
	}
}

// askedOf is the part of r its ids are read from, copied when the handler returns: r shares its
// Header with the handler's request, which a goroutine the handler left running may still write.
func askedOf(r *http.Request, w *wire) *http.Request {
	if r == nil || w == nil {
		return nil
	}
	h := http.Header{}
	for _, name := range [...]string{w.userHeader, "X-Cortad-Visit", "Cookie"} {
		if v := r.Header.Values(name); len(v) > 0 {
			h[http.CanonicalHeaderKey(name)] = append([]string(nil), v...)
		}
	}
	return &http.Request{URL: &url.URL{Path: r.URL.Path, RawQuery: r.URL.RawQuery}, Header: h}
}

func conversationOf(r *http.Request, body map[string]any) (string, string) {
	for _, k := range conversationKeys {
		if v := firstID(body[k]); v != "" {
			return v, "request"
		}
	}
	if _, chat := body["messages"].([]any); chat {
		if v := firstID(body["id"]); v != "" {
			return v, "request"
		}
	}
	q := r.URL.Query()
	for _, k := range conversationKeys {
		if v := q.Get(k); idOK(v) {
			return v, "request"
		}
	}
	if m := inPath.FindStringSubmatch(r.URL.Path); m != nil {
		return m[1], "request"
	}
	return "", ""
}

func firstID(vs ...any) string {
	for _, v := range vs {
		switch x := v.(type) {
		case string:
			if idOK(x) {
				return x
			}
		case float64:
			return strconv.FormatFloat(x, 'f', -1, 64)
		case json.Number:
			return x.String()
		}
	}
	return ""
}

func idOK(s string) bool { return s != "" && len(s) <= mostID }
