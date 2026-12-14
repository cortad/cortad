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
type piiKind struct{ label, pattern string }

var pii = []piiKind{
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
	{"phone", `\+\d[\d ()-]{6,}\d|\b\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\b0[1-9](?:[ -]?\d){7,10}\b`},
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

func alternation(kinds []piiKind) string {
	parts := make([]string, len(kinds))
	for i, p := range kinds {
		parts[i] = "(" + p.pattern + ")"
	}
	return strings.Join(parts, "|")
}

var anyPII = regexp.MustCompile(alternation(pii))

// afterCard is the kinds after card, and atStart matches one of them at the start of a string.
var afterCard = func() []piiKind {
	for i, p := range pii {
		if p.label == "card" {
			return pii[i+1:]
		}
	}
	panic("no card pattern")
}()

var atStart = regexp.MustCompile("^(?:" + alternation(afterCard) + ")")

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
	found := spans(text)
	if found == nil {
		return text
	}
	var out strings.Builder
	last := 0
	for _, s := range found {
		out.WriteString(text[last:s.start])
		out.WriteString("[redacted:" + s.label + "]")
		last = s.end
	}
	out.WriteString(text[last:])
	return out.String()
}

type span struct {
	label      string
	start, end int
}

// spans returns each span of text to mask, in order. A card candidate that fails the Luhn check is
// not masked as a card. The kinds after card are tried at its start, and the scan goes on from the
// first separator inside it, so a number at its start or inside it is still found, as in
// 415-555-0100 1234, order 12345 123-45-6789 and on 05-12-2026 07 92 00 45 66. Spans that overlap are
// masked as one, under the label of the first, so a date written right before a number can be masked
// with it: on 05-12-2026 07 92 00 45 66 gives on [redacted:phone].
//
// Go cannot search from an offset and still see the text before it, so the scan goes on in a slice
// that starts at the separator, which is no word character: each \b reads as in the whole text. The
// same holds where a card candidate starts, since card opens with \b. Matches are taken in batches that
// double, so going on costs only the text up to the next match.
func spans(text string) []span {
	var found []span
	from, done, batch := 0, 0, 1
scan:
	for {
		matches := anyPII.FindAllStringSubmatchIndex(text[from:], batch)
		for _, m := range matches[done:] {
			start, end := from+m[0], from+m[1]
			label := labelOf(pii, m)
			if label == "card" && !luhn(text[start:end]) {
				if s := atStart.FindStringSubmatchIndex(text[start:]); s != nil {
					found = addSpan(found, text, labelOf(afterCard, s), start, start+s[1])
				}
				from, done, batch = start+separator(text[start:end]), 0, 1
				continue scan
			}
			found = addSpan(found, text, label, start, end)
		}
		if len(matches) < batch {
			return found
		}
		done, batch = len(matches), 2*batch
	}
}

// addSpan adds the span text[start:end] to found, joined to the last span if they overlap, unless it is
// a phone match that is part of a number or a date.
func addSpan(found []span, text, label string, start, end int) []span {
	if label == "phone" && (insideNumber(text, start) || dateAndTime(text, start, end)) {
		return found
	}
	if n := len(found); n > 0 && start < found[n-1].end {
		if end > found[n-1].end {
			found[n-1].end = end
		}
		return found
	}
	return append(found, span{label, start, end})
}

func labelOf(kinds []piiKind, m []int) string {
	for i := range kinds {
		if m[2+2*i] >= 0 {
			return kinds[i].label
		}
	}
	panic("a match with no kind")
}

// separator is the offset of the first separator in a card candidate, or its length if it has none.
func separator(candidate string) int {
	if i := strings.IndexAny(candidate, " -"); i >= 0 {
		return i
	}
	return len(candidate)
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

// insideNumber reports whether a phone match at i starts with 0 right after a digit and a ".", as the
// fraction of 0.0123456789 does: the rest of a number, left as it is. Anything else, "Tel.0792004566"
// included, is masked.
func insideNumber(text string, i int) bool {
	if i < 2 || text[i] != '0' || text[i-1] != '.' {
		return false
	}
	c := text[i-2]
	return c >= '0' && c <= '9'
}

var dateHour = regexp.MustCompile(`^\d{2}-\d{2}-\d{4} \d{1,2}$`)

// dateAndTime reports whether the phone match text[start:end] is exactly dd-mm-yyyy and an hour,
// followed by a ":", as in 05-11-2026 09:15, and is left as it is. 07-92-004566 is masked.
func dateAndTime(text string, start, end int) bool {
	return end < len(text) && text[end] == ':' && dateHour.MatchString(text[start:end])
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
