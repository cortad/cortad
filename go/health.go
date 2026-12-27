package cortad

import "regexp"

// What CORTAD_MASK=health masks on top of pii: the identifiers a health conversation carries, each
// labelled by its HIPAA Safe Harbor category, as js/health.mjs's HEALTH lists them, in its order. Each
// pattern is (cue)(value): the cue stays so the sentence still reads, the value goes. RE2 allows no
// repeat over 1000, so the web address and a value after a biometric cue are matched to their end where
// js/health.mjs caps them near 2,048 characters; a longer one is masked whole.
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

	// A cue's tail ("ID", "no.", "number", "#", ":") and the values a cue names.
	cueTail  = `(?:[ \t]{0,8}(?:ID|Id|id|[Nn]o\.?|[Nn]umber|#))?[ \t]{0,8}[:#=]?[ \t]{0,8}`
	numbered = `[ \t]{0,8}(?:ID|[Nn]o\.?|[Nn]umber|#)`
	number   = `\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\d[A-Za-z0-9-]{1,40}`
	plate    = `\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}[ -]?\d[A-Za-z0-9-]{1,40}`
	dialed   = `\+?\(?\d[\d \t().-]{5,24}\d`
	// A number scrub already masked is labelled again by the cue before it: an NHS number reads as a phone.
	scrubbed  = `\(?\[redacted:(?:phone|card|ssn|iban)\]`
	anyNumber = scrubbed + `|` + number
	// Inline media after scrub, which may have masked runs of it as [redacted:token].
	media = `/[A-Za-z0-9.+-]{1,40};base64,[A-Za-z0-9+/=_:\[\]-]*`
	// Medicare's beneficiary identifier: its letters leave out B, I, L, O, S and Z.
	mbi      = `AC-HJKMNP-RT-Y`
	hexGroup = `[0-9A-Fa-f]{1,4}`
)

func cued(cues, value string) string {
	return `(\b(?:` + cues + `)` + cueTail + `)(` + value + `)`
}

var healthList = []struct{ label, pattern string }{
	{"url", `()(\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\.)[^ \t\r\n"'<>]*[^ \t\r\n"'<>.,;:!?)\]])`},
	{"photo", `()(\bdata:(?:image|video)` + media + `)`},
	{"biometric", `()(\bdata:audio` + media + `)`},
	{"biometric", `(\b(?:[Ff]ingerprint|[Ff]ace[ \t]?print|[Vv]oice[ \t]?print|[Rr]etinal?[ \t]{1,8}scan|[Ii]ris[ \t]{1,8}scan|[Bb]iometric)(?:[ \t]{1,8}(?:ID|[Tt]emplate|[Hh]ash|[Dd]ata))?[ \t]{0,8}[:=][ \t]{0,8})([^ \t\r\n"',;]{4,})`},
	{"fax", cued(`FAX|[Ff]ax`, scrubbed+`|`+dialed)},
	{"phone", cued(`PHONE|[Pp]hone|[Tt]elephone|TEL|[Tt]el\.?|[Mm]obile|[Cc]ell[ \t]?[Pp]hone|[Cc]ontact[ \t]{1,8}[Nn]umber`, dialed)},
	{"ssn", cued(`SSN|[Ss]ocial[ \t]{1,8}[Ss]ecurity`, `\d{3}[ \t-]?\d{2}[ \t-]?\d{4}\b`)},
	{"mrn", cued(`MRN|NHS|[Mm]edical[ \t]{1,8}[Rr]ecords?|[Pp]atient`, anyNumber)},
	{"health-plan", cued(`[Mm]ember|[Pp]olicy|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \t]{1,8}[Pp]lan|[Cc]laim|MBI|[Mm]edica(?:re|id)`+numbered+`|[Gg]roup`+numbered, anyNumber)},
	{"health-plan", `()(\b[1-9][` + mbi + `][` + mbi + `0-9]\d-?[` + mbi + `][` + mbi + `0-9]\d-?[` + mbi + `]{2}\d{2}\b)`},
	{"account", cued(`[Aa]ccount|[Aa]cct|[Ii]nvoice`, anyNumber)},
	{"vehicle", cued(`VIN|[Vv]ehicle|[Ll]icen[cs]e[ \t]{1,8}[Pp]late|[Pp]late|[Rr]egistration`+numbered, scrubbed+`|`+plate)},
	{"license", cued(`[Ll]icen[cs]e|[Cc]ertificate|[Pp]assport|DEA|NPI`, anyNumber)},
	{"device", cued(`[Ss]erial|S/N|SN|[Dd]evice|UDI|IMEI`, anyNumber)},
	{"device", `()(\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\b)`},
	{"ip", `()(\b(?:` + hexGroup + `:){7}` + hexGroup + `\b|\b(?:` + hexGroup + `:){1,7}:` + hexGroup + `(?::` + hexGroup + `){0,6}\b)`},
	{"id", cued(`ID|[Ii]dentifier|[Cc]ase`+numbered+`|[Rr]eference`+numbered+`|[Tt]ax`+numbered, number)},
	{"id", `()(\b[A-Za-z]{0,3}\d{6,}\b)`},
	{"vehicle", `()(\b[A-HJ-NPR-Z0-9]{8}[0-9X][A-HJ-NPR-Z0-9]{2}\d{6}\b)`},
	{"date", `()(\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}(?:T\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b)`},
	{"date", `()(\b(?:` + month + `[ \t]{1,8}` + day + `(?:,?[ \t]{1,8}\d{4})?|` + day + `[ \t]{1,8}(?:of[ \t]{1,8})?` + month + `(?:,?[ \t]{1,8}\d{4})?|` + month + `,?[ \t]{1,8}\d{4})\b)`},
	{"date", `(\b(?:[Aa]dmitted|[Dd]ischarged|[Dd]ied|[Bb]orn|DOB|[Dd]ate[ \t]{1,8}of[ \t]{1,8}(?:[Bb]irth|[Dd]eath|[Aa]dmission|[Dd]ischarge|[Ss]ervice))(?:[ \t]{1,8}on)?[ \t]{0,8}:?[ \t]{0,8})(\d{1,2}[/-]\d{1,2}\b)`},
	{"age", `()(\b` + over89 + `[ \t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \t-]{0,8}[Oo]ld)?\b)`},
	{"age", `(\b[Aa]ged?[ \t]{0,8}:?[ \t]{0,8})(` + over89 + `\b)`},
	{"address", `()(\b\d{1,6}[A-Za-z]?[ \t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\b\.?)`},
	{"address", `(\b(?:(?:ZIP|[Zz]ip)(?:[ \t]?[Cc]ode)?|[Pp]ost(?:al)?[ \t]?[Cc]ode)[ \t]{0,8}:?[ \t]{0,8})(\d{5}(?:-\d{4})?\b|[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}\b)`},
	{"address", `()(\b[A-Z]{2}[ \t]{1,8}\d{5}(?:-\d{4})?\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)`},
	{"address", `(\b(?:[Cc]ity|[Tt]own|[Cc]ounty|[Pp]recinct)[ \t]{0,8}[:=][ \t]{0,8}|\b(?:[Ll]ives?|[Ll]iving|[Rr]esides?|[Rr]esiding)[ \t]{1,8}in[ \t]{1,8})(` + capitalized + `)`},
	{"address", `()(\b(?:` + nameWord + `[ \t]{1,8}){1,3}(?:County|Parish|Borough)\b)`},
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

// health masks one string of words for the identifiers above, keyed JSON values written as text first.
func health(text string) string {
	if len(text) < 2 {
		return text
	}
	text = keyedText(text)
	for _, r := range healthRules {
		text = r.re.ReplaceAllString(text, r.to)
	}
	return text
}
