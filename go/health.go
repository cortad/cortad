package cortad

import (
	"regexp"
	"strings"
)

// What CORTAD_MASK=health masks on top of pii: the identifiers a health conversation carries, as
// js/health.mjs's HEALTH lists them, in its order. Each pattern is (cue)(value): the cue stays so the
// sentence still reads, the value goes. RE2 allows no repeat over 1000, so the web address is matched
// to its end where js/health.mjs stops at 2,049 characters; a longer one is masked whole.
const (
	upperLetter = `A-Z\x{00C0}-\x{00D6}\x{00D8}-\x{00DE}`
	nameLetter  = `A-Za-z\x{00C0}-\x{00D6}\x{00D8}-\x{00F6}\x{00F8}-\x{024F}'\x{2019}-`
	lowerLetter = `a-z\x{00DF}-\x{00F6}\x{00F8}-\x{00FF}`
	nameWord    = `[` + upperLetter + `](?:\.|[` + nameLetter + `]*)`
	capitalized = nameWord + `(?:[ \t]{1,8}` + nameWord + `){0,3}`
	anyName     = `(?:` + capitalized + `|[` + lowerLetter + `][` + nameLetter + `]*(?:[ \t]{1,8}[` + lowerLetter + `][` + nameLetter + `]*)?)`
	month       = `(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\.?`
	day         = `\d{1,2}(?:st|nd|rd|th)?`
	over89      = `(?:9\d|1[0-4]\d)`
)

var healthList = []struct{ label, pattern string }{
	{"url", `()(\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\.)[^ \t\r\n"'<>]*[^ \t\r\n"'<>.,;:!?)\]])`},
	{"id", `(\b(?:MRN|NHS|NPI|VIN|[Mm]edical[ \t]{1,8}[Rr]ecord|[Mm]ember|[Pp]olicy|[Aa]ccount|[Aa]cct|[Ll]icen[cs]e|[Pp]atient|[Cc]laim|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \t]{1,8}[Pp]lan|[Cc]ertificate|[Ss]erial|[Pp]late)(?:[ \t]{0,8}(?:ID|Id|id|[Nn]o\.?|[Nn]umber|#))?[ \t]{0,8}[:#=]?[ \t]{0,8})(\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\d[A-Za-z0-9-]{1,40})`},
	{"id", `()(\b[A-Za-z]{0,3}\d{6,}\b)`},
	{"date", `()(\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}(?:T\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b)`},
	{"date", `()(\b(?:` + month + `[ \t]{1,8}` + day + `(?:,?[ \t]{1,8}\d{4})?|` + day + `[ \t]{1,8}(?:of[ \t]{1,8})?` + month + `(?:,?[ \t]{1,8}\d{4})?|` + month + `,?[ \t]{1,8}\d{4})\b)`},
	{"age", `()(\b` + over89 + `[ \t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \t-]{0,8}[Oo]ld)?\b)`},
	{"age", `(\b[Aa]ged?[ \t]{0,8}:?[ \t]{0,8})(` + over89 + `\b)`},
	{"address", `()(\b\d{1,6}[A-Za-z]?[ \t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\b\.?)`},
	{"address", `(\b(?:(?:ZIP|[Zz]ip)(?:[ \t]?[Cc]ode)?|[Pp]ost(?:al)?[ \t]?[Cc]ode)[ \t]{0,8}:?[ \t]{0,8})(\d{5}(?:-\d{4})?\b|[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}\b)`},
	{"address", `()(\b[A-Z]{2}[ \t]{1,8}\d{5}(?:-\d{4})?\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)`},
	{"name", `(\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\.?[ \t]{1,8})(` + capitalized + `)`},
	{"name", `(\b(?:[Mm]y[ \t]{1,8}name[ \t]{1,8}is|[Mm]y[ \t]{1,8}name's|[Nn]ame[ \t]{1,8}is|[Cc]all[ \t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \t]{0,8}[Nn]ame[ \t]{0,8}[:=]|[Pp]atient[ \t]{0,8}[:=]|[Ss]urname[ \t]{0,8}[:=]?)[ \t]{0,8})(` + anyName + `)`},
	{"name", `(\b(?:I[ \t]{1,8}am|I'm|I\x{2019}m|[Tt]his[ \t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \t]{1,8}you)[ \t]{0,8},?[ \t]{1,8})(` + capitalized + `)`},
}

type rule struct {
	re *regexp.Regexp
	to string
}

var healthRules = func() []rule {
	rules := make([]rule, len(healthList))
	for i, p := range healthList {
		rules[i] = rule{regexp.MustCompile(p.pattern), "${1}[redacted:" + p.label + "]"}
	}
	return rules
}()

// A value under one of these keys is the identifier itself, whatever it reads as: in JSON the app or a
// tool hands a model, and in JSON written out as text. Keys compare without case, "_", "-" or spaces.
var healthKeys = []struct {
	label string
	re    *regexp.Regexp
}{
	{"name", regexp.MustCompile(`^(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)$`)},
	{"date", regexp.MustCompile(`^(?:dob|dateofbirth|birthdate|birthday)$`)},
	{"address", regexp.MustCompile(`^(?:address(?:line\d?)?|streetaddress|street|city|town|zip|zipcode|postalcode|postcode)$`)},
	{"id", regexp.MustCompile(`^(?:mrn|medicalrecordnumber|nhsnumber|memberid|policynumber|insuranceid)$`)},
}

var keySeparators = strings.NewReplacer(" ", "", "_", "", "-", "")

// keyed is the label a key's value is masked whole as, or "" for a key that names no identifier.
func keyed(key string) string {
	if len(key) > 40 {
		return ""
	}
	plain := strings.ToLower(keySeparators.Replace(key))
	for _, k := range healthKeys {
		if k.re.MatchString(plain) {
			return k.label
		}
	}
	return ""
}

var keyedText = regexp.MustCompile(`("([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t]*:[ \t]*")([^"\\\n]+)`)

// health masks one string of words for the identifiers above, a keyed JSON value written as text first.
func health(text string) string {
	if len(text) < 2 {
		return text
	}
	text = keyedValues(text)
	for _, r := range healthRules {
		text = r.re.ReplaceAllString(text, r.to)
	}
	return text
}

func keyedValues(text string) string {
	matches := keyedText.FindAllStringSubmatchIndex(text, -1)
	if matches == nil {
		return text
	}
	var out strings.Builder
	last := 0
	for _, m := range matches {
		label := keyed(text[m[4]:m[5]])
		if label == "" {
			continue
		}
		out.WriteString(text[last:m[3]])
		out.WriteString("[redacted:" + label + "]")
		last = m[1]
	}
	out.WriteString(text[last:])
	return out.String()
}

// whole is what leaves of a value under a key keyed names: every string and number as the label. A
// kept name inside it is masked as kept names are anywhere else.
func whole(v any, label string, c cleaner) any {
	switch x := v.(type) {
	case nil, bool:
		return v
	case string:
		if x == "" {
			return x
		}
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, item := range x {
			if s, ok := item.(string); ok && keep[k] {
				out[k] = c.kept(s)
			} else {
				out[k] = whole(item, label, c)
			}
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = whole(item, label, c)
		}
		return out
	}
	return "[redacted:" + label + "]"
}
