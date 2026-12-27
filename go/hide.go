package cortad

import (
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

// The words an app hides on a request (Hide): each whole phrase and each word of it, two letters or
// more, wherever it stands as a word, in any case. They stay in the app and never leave it.
const (
	mostHidden    = 100
	longestHidden = 200
)

// addHidden holds phrases on a request's words, each trimmed to longestHidden characters, up to
// mostHidden. fit is false when one did not fit: past the 100th, or cut at 200 characters.
func addHidden(words, phrases []string) (out []string, fit bool) {
	fit = true
	for _, p := range phrases {
		p = strings.TrimSpace(utf8Text(p))
		if p == "" {
			continue
		}
		if utf8.RuneCountInString(p) > longestHidden {
			p, fit = string([]rune(p)[:longestHidden]), false
		}
		switch {
		case contains(words, p):
		case len(words) < mostHidden:
			words = append(words, p)
		default:
			fit = false
		}
	}
	return words, fit
}

// utf8Text reads a phrase that is not valid UTF-8 as Latin-1, as an older record keeps a name such as
// "Jos\xe9", so the name it spells is still masked.
func utf8Text(s string) string {
	if utf8.ValidString(s) {
		return s
	}
	r := make([]rune, len(s))
	for i := 0; i < len(s); i++ {
		r[i] = rune(s[i])
	}
	return string(r)
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// hider masks a request's hidden words. Go's regular expressions have no lookaround, so a match beside
// a Latin letter or digit is checked here, and the next alternative is tried where a longer one is
// rejected: "Jane" in "Jane Doex" when "Jane Doe" is hidden.
type hider struct {
	any  *regexp.Regexp
	each []*regexp.Regexp
}

func newHider(phrases []string) (*hider, error) {
	var all []string
	for _, p := range phrases {
		for _, w := range append([]string{p}, strings.Fields(p)...) {
			if utf8.RuneCountInString(w) >= 2 && !contains(all, w) {
				all = append(all, w)
			}
		}
	}
	if len(all) == 0 {
		return nil, nil
	}
	sort.SliceStable(all, func(i, j int) bool { return utf8.RuneCountInString(all[i]) > utf8.RuneCountInString(all[j]) })
	h := &hider{each: make([]*regexp.Regexp, len(all))}
	for i, w := range all {
		all[i] = regexp.QuoteMeta(w)
		re, err := regexp.Compile(`^(?i:` + all[i] + `)`)
		if err != nil {
			return nil, err
		}
		h.each[i] = re
	}
	re, err := regexp.Compile(`(?i:` + strings.Join(all, "|") + `)`)
	if err != nil {
		return nil, err
	}
	h.any = re
	return h, nil
}

func (h *hider) mask(text string) string {
	if h == nil {
		return text
	}
	var out strings.Builder
	last, from := 0, 0
	for from < len(text) {
		loc := h.any.FindStringIndex(text[from:])
		if loc == nil {
			break
		}
		start, end := from+loc[0], h.at(text, from+loc[0])
		if end < 0 {
			_, size := utf8.DecodeRuneInString(text[start:])
			from = start + size
			continue
		}
		out.WriteString(text[last:start])
		out.WriteString("[redacted:hidden]")
		last, from = end, end
	}
	if last == 0 {
		return text
	}
	out.WriteString(text[last:])
	return out.String()
}

// at is where the first hidden word standing alone at start ends, or -1 where none does.
func (h *hider) at(text string, start int) int {
	if before, _ := utf8.DecodeLastRuneInString(text[:start]); start > 0 && latin(before) {
		return -1
	}
	for _, re := range h.each {
		m := re.FindStringIndex(text[start:])
		if m == nil {
			continue
		}
		end := start + m[1]
		if after, _ := utf8.DecodeRuneInString(text[end:]); end == len(text) || !latin(after) {
			return end
		}
	}
	return -1
}

// latin is a letter or digit that makes a match part of a longer word. Scripts written without spaces
// between words, Chinese say, are masked wherever the words stand.
func latin(r rune) bool {
	return r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r >= 0xC0 && r <= 0x24F && r != 0xD7 && r != 0xF7
}
