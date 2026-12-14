package cortad

import (
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

// The words an app hides on a turn (Hide): each whole phrase and each word of it, two letters or more,
// wherever it stands as a word, in any case. They stay in the app and never leave it.
const (
	mostHidden    = 100
	longestHidden = 200
)

// addHidden holds phrases on a turn's words, each trimmed to longestHidden characters, up to mostHidden.
func addHidden(words, phrases []string) []string {
	for _, p := range phrases {
		if len(words) >= mostHidden {
			break
		}
		p = strings.TrimSpace(p)
		if n := utf8.RuneCountInString(p); n > longestHidden {
			p = string([]rune(p)[:longestHidden])
		}
		if p != "" && !contains(words, p) {
			words = append(words, p)
		}
	}
	return words
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// hider masks a turn's hidden words. Go's regular expressions have no lookaround, so a match beside a
// Latin letter or digit is checked here, and the next alternative is tried where a longer one is
// rejected: "Jane" in "Jane Doex" when "Jane Doe" is hidden.
type hider struct {
	any  *regexp.Regexp
	each []*regexp.Regexp
}

func newHider(phrases []string) *hider {
	var all []string
	for _, p := range phrases {
		for _, w := range append([]string{p}, strings.Fields(p)...) {
			if utf8.RuneCountInString(w) >= 2 && !contains(all, w) {
				all = append(all, w)
			}
		}
	}
	if len(all) == 0 {
		return nil
	}
	sort.SliceStable(all, func(i, j int) bool { return utf8.RuneCountInString(all[i]) > utf8.RuneCountInString(all[j]) })
	h := &hider{each: make([]*regexp.Regexp, len(all))}
	for i, w := range all {
		all[i] = regexp.QuoteMeta(w)
		h.each[i] = regexp.MustCompile(`^(?i:` + all[i] + `)`)
	}
	h.any = regexp.MustCompile(`(?i:` + strings.Join(all, "|") + `)`)
	return h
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
