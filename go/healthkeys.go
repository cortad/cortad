package cortad

import (
	"regexp"
	"strings"
)

// A value under one of these keys is the identifier itself, whatever it reads as: in JSON the app or a
// tool hands a model, and in JSON written out as text. Keys compare without case, "_", "-" or spaces.
var healthKeys = []struct {
	label string
	re    *regexp.Regexp
}{
	{"name", regexp.MustCompile(`^(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)?name|patient)$`)},
	{"date", regexp.MustCompile(`^(?:dob|dod|dateofbirth|birthdate|birthday|dateofdeath|deathdate|admissiondate|admitdate|dischargedate)$`)},
	{"address", regexp.MustCompile(`^(?:(?:home|mailing|street)?address(?:line\d?)?|street|city|town|county|precinct|zip|zipcode|postalcode|postcode|latitude|longitude|lat|lng|lon|geo|geolocation|coordinates)$`)},
	{"phone", regexp.MustCompile(`^(?:phone|phonenumber|telephone|tel|mobile|mobilenumber|cellphone)$`)},
	{"fax", regexp.MustCompile(`^(?:fax|faxnumber)$`)},
	{"email", regexp.MustCompile(`^(?:email|emailaddress)$`)},
	{"ssn", regexp.MustCompile(`^(?:ssn|socialsecuritynumber)$`)},
	{"mrn", regexp.MustCompile(`^(?:mrn|medicalrecordnumber|patientid|nhsnumber)$`)},
	{"health-plan", regexp.MustCompile(`^(?:memberid|membernumber|policynumber|policyid|insuranceid|insurancenumber|subscriberid|groupnumber|beneficiaryid|healthplanid|mbi|medicareid|medicaidid|claimnumber|claimid)$`)},
	{"account", regexp.MustCompile(`^(?:accountnumber|acctnumber|bankaccount|iban|cardnumber)$`)},
	{"license", regexp.MustCompile(`^(?:licen[cs]enumber|drivers?licen[cs]e|passport|passportnumber|certificatenumber|npi|dea)$`)},
	{"vehicle", regexp.MustCompile(`^(?:vin|licen[cs]eplate|plate|platenumber|vehicleid)$`)},
	{"device", regexp.MustCompile(`^(?:serial|serialnumber|deviceid|udi|imei|macaddress)$`)},
	{"ip", regexp.MustCompile(`^(?:ip|ipaddress)$`)},
	{"biometric", regexp.MustCompile(`^(?:fingerprint|voiceprint|faceprint|biometric|biometrics)$`)},
	{"photo", regexp.MustCompile(`^(?:photo|photograph|picture|avatar|headshot|selfie|portrait|profilephoto|profilepicture)$`)},
	{"id", regexp.MustCompile(`^(?:username|nationalid|governmentid|taxid)$`)},
}

var keySeparators = strings.NewReplacer(" ", "", "_", "", "-", "")

func plainKey(key string) string { return strings.ToLower(keySeparators.Replace(key)) }

// keyed is the label a key's value is masked whole as, or "" for a key that names no identifier.
func keyed(key string) string {
	if len(key) > 40 {
		return ""
	}
	plain := plainKey(key)
	for _, k := range healthKeys {
		if k.re.MatchString(plain) {
			return k.label
		}
	}
	return ""
}

// A bare `name` stays where it names a tool, a function, an error or a signal: in an object that also
// holds one of toolKeys with an object under it (or a string under "arguments"), or a type in toolTypes,
// or, in a body, one under a key in namingKeys. Every other is a person's: a plain value beside a name is
// as likely an intake form's answer as a tool's (js/health.mjs).
var (
	toolKeys   = []string{"arguments", "input", "parameters", "args", "input_schema", "inputSchema", "response"}
	toolTypes  = map[string]bool{"function": true, "tool": true, "tool_use": true, "function_call": true, "tool-call": true}
	namingKeys = map[string]bool{"error": true, "function": true, "signals": true}
)

func bareName(key string) bool { return plainKey(key) == "name" }

func namesATool(holder object, at string) bool {
	if namingKeys[at] {
		return true
	}
	if typ, _ := holder.get("type").(string); toolTypes[typ] {
		return true
	}
	for _, m := range holder {
		if contains(toolKeys, m.key) && toolValue(m.key, m.value) {
			return true
		}
	}
	return false
}

func toolValue(key string, v any) bool {
	switch v.(type) {
	case object, map[string]any:
		return true
	case string:
		return key == "arguments"
	}
	return false
}

// toolStart is toolValue for JSON text, read from the first character of the value.
func toolStart(key string, c byte) bool { return c == '{' || (key == "arguments" && c == '"') }

// keyedIn is keyed for a key of holder, the object found under at.
func keyedIn(key string, holder object, at string) string {
	label := keyed(key)
	if label == "name" && bareName(key) && namesATool(holder, at) {
		return ""
	}
	return label
}

var jsonKey = regexp.MustCompile(`"([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t\r\n]*:[ \t\r\n]*`)

// keyedText masks JSON written out as text (a tool's arguments, say): the value under a key keyed names
// goes whole as "[redacted:<label>]", a string, a number, or an object or a list with all it holds. A
// value cut short runs to the end of the text, and that goes too. Empty strings, null, true and false
// stay. Every mark the scan stops at is ASCII, so it walks bytes.
func keyedText(text string) string {
	var out strings.Builder
	var tools map[int]bool
	from := 0
	for at := 0; ; {
		m := jsonKey.FindStringSubmatchIndex(text[at:])
		if m == nil {
			break
		}
		key := text[at+m[2] : at+m[3]]
		label := keyed(key)
		if label == "name" && bareName(key) {
			if tools == nil {
				tools = toolNames(text)
			}
			if tools[at+m[0]] {
				label = ""
			}
		}
		at += m[1]
		if label == "" {
			continue
		}
		end := valueEnd(text, at)
		switch text[at:end] {
		case "", `""`, "null", "true", "false":
			continue
		}
		out.WriteString(text[from:at])
		out.WriteString(`"[redacted:` + label + `]"`)
		from, at = end, end
	}
	if from == 0 {
		return text
	}
	out.WriteString(text[from:])
	return out.String()
}

// valueEnd is where the JSON value at text[at] ends, or the end of the text for one cut short.
func valueEnd(text string, at int) int {
	if at == len(text) {
		return at
	}
	switch text[at] {
	case '"':
		for i := at + 1; i < len(text); i++ {
			switch text[i] {
			case '\\':
				i++
			case '"':
				return i + 1
			}
		}
		return len(text)
	case '{', '[':
		depth := 0
		for i := at; i < len(text); i++ {
			switch text[i] {
			case '"':
				i = valueEnd(text, i) - 1
			case '{', '[':
				depth++
			case '}', ']':
				if depth--; depth == 0 {
					return i + 1
				}
			}
		}
		return len(text)
	}
	i := at
	for i < len(text) && strings.IndexByte(",}] \t\r\n", text[i]) < 0 {
		i++
	}
	return i
}

// toolNames is where JSON text names a tool: the position of each bare "name" key whose object holds
// one of toolKeys with an object after it (or a string after "arguments"), or a type in toolTypes.
// Braces are counted outside strings, and a name this reading misses is a person's.
func toolNames(text string) map[int]bool {
	type frame struct {
		names []int
		tool  bool
	}
	found := map[int]bool{}
	closed := func(f *frame) {
		for _, at := range f.names {
			found[at] = f.tool
		}
	}
	open := []*frame{{}}
	for i := 0; i < len(text); i++ {
		switch text[i] {
		case '{':
			open = append(open, &frame{})
		case '}':
			if len(open) > 1 {
				closed(open[len(open)-1])
				open = open[:len(open)-1]
			}
		case '"':
			end := valueEnd(text, i)
			if colon := afterSpace(text, end); colon < len(text) && text[colon] == ':' {
				f, key := open[len(open)-1], text[i+1:end-1]
				switch {
				case bareName(key):
					f.names = append(f.names, i)
				case key == "type":
					f.tool = f.tool || toolTypes[stringAt(text, afterSpace(text, colon+1))]
				case contains(toolKeys, key):
					value := afterSpace(text, colon+1)
					f.tool = f.tool || value < len(text) && toolStart(key, text[value])
				}
			}
			i = end - 1
		}
	}
	for _, f := range open {
		closed(f)
	}
	return found
}

func afterSpace(text string, i int) int {
	for i < len(text) && strings.IndexByte(" \t\r\n", text[i]) >= 0 {
		i++
	}
	return i
}

// stringAt is the JSON string at text[i], as written, or "" where none starts.
func stringAt(text string, i int) string {
	if i >= len(text) || text[i] != '"' {
		return ""
	}
	if end := valueEnd(text, i); end-1 > i+1 {
		return text[i+1 : end-1]
	}
	return ""
}

// whole is what leaves of a value under a key keyed names: every string and number as the label, kept
// names too. A keyed key further down gives its own label; at is the key the value sits under, and
// keys go through the turn's mask as everywhere else.
func whole(v any, label, at string, c cleaner) any {
	switch x := v.(type) {
	case nil, bool:
		return v
	case string:
		if x == "" {
			return x
		}
	case map[string]any:
		return whole(sortedObject(x), label, at, c)
	case object:
		out, used := make(object, len(x)), c.keysUsed()
		for i, m := range x {
			inner := keyedIn(m.key, x, at)
			if inner == "" {
				inner = label
			}
			out[i] = member{c.key(m.key, used), whole(m.value, inner, m.key, c)}
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = whole(item, label, at, c)
		}
		return out
	}
	return "[redacted:" + label + "]"
}
