package cortad

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Who is talking and in which conversation, read when the request ends from what it already
// carries, as the npm package reads it (js/infer.mjs). The body was kept only for this and is
// never sent.

const mostID = 200

var (
	conversationKeys = []string{"conversationId", "conversation_id", "sessionId", "session_id", "chatId", "chat_id", "threadId", "thread_id", "convoId", "convo_id"}
	inPath           = regexp.MustCompile(`/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|$)`)
	sessions         = regexp.MustCompile(`(?:^|;\s*)(__session|__Secure-authjs\.session-token|authjs\.session-token|__Secure-next-auth\.session-token|next-auth\.session-token|sb-access-token|connect\.sid|sessionid|session|sid)=([^;]{8,})`)
	visitID          = regexp.MustCompile(`^[0-9a-f-]{8,64}$`)
)

func inferRequest(t *turn, r *http.Request) {
	body := map[string]any{}
	if b := t.body.take(); len(b) > 0 {
		var v any
		if json.Unmarshal(b, &v) == nil {
			if m, ok := v.(map[string]any); ok {
				body = m
			}
		}
	}
	if t.user == "" {
		t.user, t.userSource = personOf(r, body)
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

func personOf(r *http.Request, body map[string]any) (string, string) {
	if v := r.Header.Get("X-User-Id"); idOK(v) {
		return v, "header"
	}
	if v := firstID(body["userId"], body["user_id"], stringOnly(body["user"])); v != "" {
		return v, "body"
	}
	if sub := tokenSubject(r.Header.Get("Authorization")); sub != "" {
		return sub, "token"
	}
	m := sessions.FindStringSubmatch(r.Header.Get("Cookie"))
	if m == nil || len(m[2]) > 4096 {
		return "", ""
	}
	value := m[2]
	if v, err := url.QueryUnescape(value); err == nil {
		value = v
	}
	if sub := tokenSubject("Bearer " + value); sub != "" {
		return sub, "token"
	}
	return m[1] + ":" + value, "session"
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

// tokenSubject is the subject of a bearer JSON Web Token, read without verifying it: it names a
// person for grouping only.
func tokenSubject(header string) string {
	if len(header) > 8192 || len(header) < 8 || !strings.EqualFold(header[:7], "bearer ") {
		return ""
	}
	parts := strings.Split(strings.TrimSpace(header[7:]), ".")
	if len(parts) != 3 {
		return ""
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return ""
	}
	var claims map[string]any
	if json.Unmarshal(raw, &claims) != nil {
		return ""
	}
	return firstID(claims["sub"], claims["user_id"], claims["uid"], claims["id"])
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

func stringOnly(v any) any {
	if s, ok := v.(string); ok {
		return s
	}
	return nil
}

func idOK(s string) bool { return s != "" && len(s) <= mostID }
