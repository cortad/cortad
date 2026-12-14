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
	{"name", regexp.MustCompile(`^(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)$`)},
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

var jsonKey = regexp.MustCompile(`"([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t\r\n]*:[ \t\r\n]*`)

// keyedText masks JSON written out as text (a tool's arguments, say): the value under a key keyed names
// goes whole as "[redacted:<label>]", a string, a number, or an object or a list with all it holds. A
// value cut short runs to the end of the text, and that goes too. Empty strings, null, true and false
// stay. Every mark the scan stops at is ASCII, so it walks bytes.
func keyedText(text string) string {
	var out strings.Builder
	from := 0
	for at := 0; ; {
		m := jsonKey.FindStringSubmatchIndex(text[at:])
		if m == nil {
			break
		}
		label := keyed(text[at+m[2] : at+m[3]])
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

// whole is what leaves of a value under a key keyed names: every string and number as the label, kept
// names too. A keyed key further down gives its own label.
func whole(v any, label string) any {
	switch x := v.(type) {
	case nil, bool:
		return v
	case string:
		if x == "" {
			return x
		}
	case map[string]any:
		for k, item := range x {
			inner := keyed(k)
			if inner == "" {
				inner = label
			}
			x[k] = whole(item, inner)
		}
		return x
	case []any:
		for i, item := range x {
			x[i] = whole(item, label)
		}
		return x
	}
	return "[redacted:" + label + "]"
}
