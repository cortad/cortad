package cortad

import (
	"bytes"
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Secrets and personal identifiers, masked in every word a turn carries before it leaves the app:
// the list js/pii.mjs holds, in its order. Go's regular expressions have no lookbehind, so the two
// patterns that use one here match from any position, which can only mask more.
var pii = []struct{ label, pattern string }{
	{"jwt", `\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`},
	{"aws", `\b(?:AKIA|ASIA|AIDA|AROA|AGPA)[0-9A-Z]{16}\b`},
	{"github", `\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b`},
	{"slack", `\bxox[abposr]-[A-Za-z0-9-]{10,}`},
	{"gcp", `\bAIza[0-9A-Za-z_-]{35}\b`},
	{"apikey", `\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}`},
	{"auth", `\b[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z0-9._~+/=-]{12,}`},
	{"url-cred", `[a-z][a-z0-9+.-]{0,30}://[^\s/@:]{1,256}:[^\s/@]{1,256}@`},
	{"email", `[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}\b`},
	{"ssn", `\b\d{3}-\d{2}-\d{4}\b`},
	{"card", `\b\d(?:[ -]?\d){12,18}\b`},
	{"iban", `\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b`},
	{"phone", `\+\d[\d ()-]{6,}\d|\b\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b`},
	{"ip", `\b\d{1,3}(?:\.\d{1,3}){3}\b`},
	{"token", `[A-Za-z0-9_-]{32,}`},
}

// email is the one pattern a kept name's value still goes through: an id or a name can be an
// address, and masking one leaves every other id as the evaluation needs it.
var email = func() *regexp.Regexp {
	for _, p := range pii {
		if p.label == "email" {
			return regexp.MustCompile(p.pattern)
		}
	}
	panic("no email pattern")
}()

var anyPII = func() *regexp.Regexp {
	parts := make([]string, len(pii))
	for i, p := range pii {
		parts[i] = "(" + p.pattern + ")"
	}
	return regexp.MustCompile(strings.Join(parts, "|"))
}()

const (
	keyBegin = "-----BEGIN "
	keyEnd   = "-----END "
	keyMark  = "PRIVATE KEY-----"
)

// scrub masks one string of words.
func scrub(text string) string {
	if len(text) < 7 {
		return text
	}
	text = privateKeys(text)
	matches := anyPII.FindAllStringSubmatchIndex(text, -1)
	if matches == nil {
		return text
	}
	var out strings.Builder
	last := 0
	for _, m := range matches {
		label := ""
		for i := range pii {
			if m[2+2*i] >= 0 {
				label = pii[i].label
				break
			}
		}
		if label == "" || (label == "card" && !luhn(text[m[0]:m[1]])) {
			continue
		}
		out.WriteString(text[last:m[0]])
		out.WriteString("[redacted:" + label + "]")
		last = m[1]
	}
	out.WriteString(text[last:])
	return out.String()
}

// privateKeys masks PEM private key blocks, which RE2 cannot bound as the other patterns do.
func privateKeys(text string) string {
	for {
		i := strings.Index(text, keyBegin)
		if i < 0 {
			return text
		}
		head := text[i+len(keyBegin):]
		mark := strings.Index(head, keyMark)
		if mark < 0 || mark > 40 {
			return text
		}
		body := head[mark+len(keyMark):]
		end := strings.Index(body, keyEnd)
		if end < 0 || end > 8192 {
			return text
		}
		tail := body[end+len(keyEnd):]
		close := strings.Index(tail, keyMark)
		if close < 0 || close > 40 {
			return text
		}
		rest := tail[close+len(keyMark):]
		text = text[:i] + "[redacted:key]" + rest
	}
}

func luhn(s string) bool {
	sum, double := 0, false
	for i := len(s) - 1; i >= 0; i-- {
		c := s[i]
		if c < '0' || c > '9' {
			continue
		}
		v := int(c - '0')
		if double {
			v *= 2
			if v > 9 {
				v -= 9
			}
		}
		sum += v
		double = !double
	}
	return sum%10 == 0
}

// Names whose values are ids, digests and kinds a mask must never touch (js/encode.mjs). `user` is not
// one: in a provider's body it is the app's own name for a person, often an email.
var keep = map[string]bool{"id": true, "conversation": true, "model": true, "provider": true, "host": true, "role": true, "type": true, "finish": true, "method": true, "kind": true, "name": true, "tool_call_id": true, "tool_use_id": true, "call_id": true, "toolUseId": true, "object": true, "finish_reason": true, "stop_reason": true, "finishReason": true, "event": true, "index": true, "item_id": true, "response_id": true, "previous_response_id": true, "responseId": true, "modelVersion": true, "status": true, "system_fingerprint": true}

// cleaner is the mask for one turn's strings (js/health.mjs's cleaner): pii's, then with health on
// the health list's, then the words the app hid on the request. With either of those, object keys go
// through it too, each key once: keys holds what each became, up to mostKeys.
type cleaner struct {
	health bool
	hidden *hider
	keys   map[string]string
}

const mostKeys = 10_000

func newCleaner(health bool, hidden *hider) cleaner {
	c := cleaner{health: health, hidden: hidden}
	if health || hidden != nil {
		c.keys = map[string]string{}
	}
	return c
}

// keysUsed holds the keys one object has left as, so that two masked alike are told apart.
func (c cleaner) keysUsed() map[string]bool {
	if c.keys == nil {
		return nil
	}
	return map[string]bool{}
}

// key is what an object's key leaves as. A kept name stays; a key masked as one before it in the same
// object takes a count: the second "[redacted:date]" is "[redacted:date] 2".
func (c cleaner) key(key string, used map[string]bool) string {
	if used == nil {
		return key
	}
	masked, seen := c.keys[key]
	if keep[key] {
		masked = key
	} else if !seen {
		masked = c.words(key)
		if len(c.keys) < mostKeys {
			c.keys[key] = masked
		}
	}
	out := masked
	for n := 2; masked != key && used[out]; n++ {
		out = masked + " " + strconv.Itoa(n)
	}
	used[out] = true
	return out
}

func (c cleaner) words(text string) string {
	text = scrub(text)
	if c.health {
		text = health(text)
	}
	return c.hidden.mask(text)
}

// kept is a kept name's value: emails and hidden words are all it loses.
func (c cleaner) kept(text string) string {
	return c.hidden.mask(email.ReplaceAllLiteralString(text, "[redacted:email]"))
}

// under is the label everything under key of holder, the object found under at, is masked as, with
// health on.
func (c cleaner) under(key string, holder object, at string) string {
	if !c.health {
		return ""
	}
	return keyedIn(key, holder, at)
}

// maskBody masks the strings of a body as it crossed the network: JSON value by value, each event
// of a stream or line of NDJSON the same way, and anything else as words.
func maskBody(b []byte, typ string, c cleaner) string {
	if len(b) == 0 {
		return ""
	}
	t := bytes.TrimSpace(b)
	if len(t) > 0 && (t[0] == '{' || t[0] == '[') && json.Valid(t) {
		return maskJSON(t, c)
	}
	if strings.Contains(typ, "event-stream") || bytes.HasPrefix(t, []byte("data:")) || bytes.HasPrefix(t, []byte("event:")) || strings.Contains(typ, "ndjson") || (len(t) > 0 && t[0] == '{') {
		lines := strings.Split(string(b), "\n")
		for i, line := range lines {
			lines[i] = maskLine(line, c)
		}
		return strings.Join(lines, "\n")
	}
	return c.words(string(b))
}

func maskLine(line string, c cleaner) string {
	payload, prefix := line, ""
	if strings.HasPrefix(line, "data:") {
		prefix, payload = "data:", line[5:]
		if strings.HasPrefix(payload, " ") {
			prefix, payload = "data: ", payload[1:]
		}
	} else if strings.HasPrefix(line, "event:") || strings.HasPrefix(line, "id:") || strings.HasPrefix(line, ":") || line == "" {
		return line
	}
	trimmed := strings.TrimRight(payload, "\r")
	if json.Valid([]byte(trimmed)) {
		return prefix + maskJSON([]byte(trimmed), c) + payload[len(trimmed):]
	}
	return prefix + c.words(payload)
}

func maskJSON(b []byte, c cleaner) string {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	v, err := decodeJSON(d, 0)
	if err != nil {
		return c.words(string(b))
	}
	return string(encodeJSON(masked(v, "", "", c)))
}

var (
	dataURL    = regexp.MustCompile(`^data:[\w/+.-]+;base64,`)
	base64Text = regexp.MustCompile(`^[A-Za-z0-9+/=\s]+$`)
)

// inline is an image or a sound sent inline, as its size: its bytes never leave the app, as the npm
// package's capture reads them (js/capture/read.mjs).
func inline(s, key string) (string, bool) {
	if len(s) <= 2048 || !(dataURL.MatchString(s) || (key == "data" && base64Text.MatchString(s[:2048]))) {
		return "", false
	}
	return "[inline " + strconv.Itoa(int(math.Round(float64(len(s))*3/4/1024))) + " KB]", true
}

// masked is a decoded value as it leaves: key is the key a string sits under, and at the key a value
// sits under, which a list's items share.
func masked(v any, key, at string, c cleaner) any {
	switch x := v.(type) {
	case string:
		if size, ok := inline(x, key); ok {
			return size
		}
		if keep[key] {
			return c.kept(x)
		}
		return c.words(x)
	case map[string]any:
		return masked(sortedObject(x), key, at, c)
	case object:
		out, used := make(object, len(x)), c.keysUsed()
		for i, m := range x {
			value := m.value
			if label := c.under(m.key, x, at); label != "" {
				value = whole(value, label, m.key, c)
			} else {
				value = masked(value, m.key, m.key, c)
			}
			out[i] = member{c.key(m.key, used), value}
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = masked(item, "", at, c)
		}
		return out
	}
	return v
}
