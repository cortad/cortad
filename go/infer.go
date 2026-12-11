package cortad

import (
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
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
	visitLanguage    = regexp.MustCompile(`(?:^|,)[ \t]*x-cortad-([0-9a-f]{8})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{8})[ \t]*(?:,|$)`)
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
	if t.visit == "" {
		t.visit = visitOf(r)
	}
}

// The Cortad page tag's visit, which links the turn to its recording: its header on a request to the
// page's own server; on the app's other hosts a Content-Language entry x-cortad- and its 32 hex digits
// in four groups of 8, a valid BCP 47 tag CORS lets through unasked; or its cookie, up to the first
// dot, where the app sends credentials. Any site's page can send that Content-Language unasked too, so
// it counts only on a request the browser marks as from the app's own site, which page script cannot fake.
func visitOf(r *http.Request) string {
	if v := r.Header.Get("X-Cortad-Visit"); visitID.MatchString(v) {
		return v
	}
	if sameSite(r) {
		if m := visitLanguage.FindStringSubmatch(r.Header.Get("Content-Language")); m != nil {
			return m[1] + "-" + m[2] + "-" + m[3] + "-" + m[4] + "-" + m[5] + m[6]
		}
	}
	if c, err := r.Cookie("cortad_visit"); err == nil {
		if v, _, _ := strings.Cut(c.Value, "."); visitID.MatchString(v) {
			return v
		}
	}
	return ""
}

func sameSite(r *http.Request) bool {
	v := r.Header.Values("Sec-Fetch-Site")
	return len(v) == 1 && (v[0] == "same-origin" || v[0] == "same-site")
}

// askedOf is the part of r its ids are read from, copied when the handler returns: r shares its
// Header with the handler's request, which a goroutine the handler left running may still write.
func askedOf(r *http.Request, w *wire) *http.Request {
	if r == nil || w == nil {
		return nil
	}
	h := http.Header{}
	for _, name := range [...]string{w.userHeader, "X-Cortad-Visit", "Content-Language", "Sec-Fetch-Site", "Cookie"} {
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
