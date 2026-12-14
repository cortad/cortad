package com.cortad;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What CORTAD_MASK=health masks on top of {@link Pii}: js/health.mjs's list, each pattern labelled by its
 * HIPAA Safe Harbor category, written as it is there and applied in its order, one pattern at a time. Each
 * pattern is (cue)(value): the cue stays, the value goes. The word edge is spelled out in ASCII as
 * {@link Pii} spells it, and Java's {@code \d} is ASCII already. test/fixtures/health.json holds the texts
 * every runtime must mask alike.
 */
final class Health {
    private static final String UPPER = "A-Z\\u00C0-\\u00D6\\u00D8-\\u00DE";
    private static final String LETTER = "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F'\\u2019-";
    private static final String LOWER = "a-z\\u00DF-\\u00F6\\u00F8-\\u00FF";
    private static final String WORD = "[" + UPPER + "](?:\\.|[" + LETTER + "]*)";
    private static final String CAPITALIZED = WORD + "(?:[ \\t]{1,8}" + WORD + "){0,3}";
    private static final String NAME = "(?:" + CAPITALIZED + "|[" + LOWER + "][" + LETTER + "]*(?:[ \\t]{1,8}[" + LOWER + "][" + LETTER + "]*)?)";
    private static final String MONTH = "(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\\.?";
    private static final String DAY = "\\d{1,2}(?:st|nd|rd|th)?";
    private static final String OVER_89 = "(?:9\\d|1[0-4]\\d)";

    // A cue's tail ("ID", "no.", "number", "#", ":") and the values a cue names.
    private static final String SUFFIX = "(?:[ \\t]{0,8}(?:ID|Id|id|[Nn]o\\.?|[Nn]umber|#))?[ \\t]{0,8}[:#=]?[ \\t]{0,8}";
    private static final String NUMBERED = "[ \\t]{0,8}(?:ID|[Nn]o\\.?|[Nn]umber|#)";
    private static final String NUMBER = "\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\\d[A-Za-z0-9-]{1,40}";
    private static final String PLATE = "\\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}[ -]?\\d[A-Za-z0-9-]{1,40}";
    private static final String DIALED = "\\+?\\(?\\d[\\d \\t().-]{5,24}\\d";
    // A number scrub already masked is labelled again by the cue before it: an NHS number reads as a phone.
    private static final String SCRUBBED = "\\(?\\[redacted:(?:phone|card|ssn|iban)\\]";
    // Inline media after scrub, which may have masked runs of it as [redacted:token].
    private static final String MEDIA = "/[A-Za-z0-9.+-]{1,40};base64,[A-Za-z0-9+/=_:\\[\\]-]*";
    // Medicare's beneficiary identifier: its letters leave out B, I, L, O, S and Z.
    private static final String MBI = "AC-HJKMNP-RT-Y";
    private static final String HEX = "[0-9A-Fa-f]{1,4}";

    private static String cued(String cues) {
        return cued(cues, SCRUBBED + "|" + NUMBER);
    }

    private static String cued(String cues, String value) {
        return "(\\b(?:" + cues + ")" + SUFFIX + ")(" + value + ")";
    }

    static final List<Pii.Kind> KINDS = List.of(
            new Pii.Kind("url", "()(\\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\\.)[^ \\t\\r\\n\"'<>]{0,2048}[^ \\t\\r\\n\"'<>.,;:!?)\\]])"),
            new Pii.Kind("photo", "()(\\bdata:(?:image|video)" + MEDIA + ")"),
            new Pii.Kind("biometric", "()(\\bdata:audio" + MEDIA + ")"),
            new Pii.Kind("biometric", "(\\b(?:[Ff]ingerprint|[Ff]ace[ \\t]?print|[Vv]oice[ \\t]?print|[Rr]etinal?[ \\t]{1,8}scan|[Ii]ris[ \\t]{1,8}scan|[Bb]iometric)(?:[ \\t]{1,8}(?:ID|[Tt]emplate|[Hh]ash|[Dd]ata))?[ \\t]{0,8}[:=][ \\t]{0,8})([^ \\t\\r\\n\"',;]{4,2048})"),
            new Pii.Kind("fax", cued("FAX|[Ff]ax", SCRUBBED + "|" + DIALED)),
            new Pii.Kind("phone", cued("PHONE|[Pp]hone|[Tt]elephone|TEL|[Tt]el\\.?|[Mm]obile|[Cc]ell[ \\t]?[Pp]hone|[Cc]ontact[ \\t]{1,8}[Nn]umber", DIALED)),
            new Pii.Kind("ssn", cued("SSN|[Ss]ocial[ \\t]{1,8}[Ss]ecurity", "\\d{3}[ \\t-]?\\d{2}[ \\t-]?\\d{4}\\b")),
            new Pii.Kind("mrn", cued("MRN|NHS|[Mm]edical[ \\t]{1,8}[Rr]ecords?|[Pp]atient")),
            new Pii.Kind("health-plan", cued("[Mm]ember|[Pp]olicy|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \\t]{1,8}[Pp]lan|[Cc]laim|MBI|[Mm]edica(?:re|id)" + NUMBERED + "|[Gg]roup" + NUMBERED)),
            new Pii.Kind("health-plan", "()(\\b[1-9][" + MBI + "][" + MBI + "0-9]\\d-?[" + MBI + "][" + MBI + "0-9]\\d-?[" + MBI + "]{2}\\d{2}\\b)"),
            new Pii.Kind("account", cued("[Aa]ccount|[Aa]cct|[Ii]nvoice")),
            new Pii.Kind("vehicle", cued("VIN|[Vv]ehicle|[Ll]icen[cs]e[ \\t]{1,8}[Pp]late|[Pp]late|[Rr]egistration" + NUMBERED, SCRUBBED + "|" + PLATE)),
            new Pii.Kind("license", cued("[Ll]icen[cs]e|[Cc]ertificate|[Pp]assport|DEA|NPI")),
            new Pii.Kind("device", cued("[Ss]erial|S/N|SN|[Dd]evice|UDI|IMEI")),
            new Pii.Kind("device", "()(\\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\\b)"),
            new Pii.Kind("ip", "()(\\b(?:" + HEX + ":){7}" + HEX + "\\b|\\b(?:" + HEX + ":){1,7}:" + HEX + "(?::" + HEX + "){0,6}\\b)"),
            new Pii.Kind("id", cued("ID|[Ii]dentifier|[Cc]ase" + NUMBERED + "|[Rr]eference" + NUMBERED + "|[Tt]ax" + NUMBERED, NUMBER)),
            new Pii.Kind("id", "()(\\b[A-Za-z]{0,3}\\d{6,}\\b)"),
            new Pii.Kind("vehicle", "()(\\b[A-HJ-NPR-Z0-9]{8}[0-9X][A-HJ-NPR-Z0-9]{2}\\d{6}\\b)"),
            new Pii.Kind("date", "()(\\b(?:\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}(?:T\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2}))\\b)"),
            new Pii.Kind("date", "()(\\b(?:" + MONTH + "[ \\t]{1,8}" + DAY + "(?:,?[ \\t]{1,8}\\d{4})?|" + DAY + "[ \\t]{1,8}(?:of[ \\t]{1,8})?" + MONTH + "(?:,?[ \\t]{1,8}\\d{4})?|" + MONTH + ",?[ \\t]{1,8}\\d{4})\\b)"),
            new Pii.Kind("date", "(\\b(?:[Aa]dmitted|[Dd]ischarged|[Dd]ied|[Bb]orn|DOB|[Dd]ate[ \\t]{1,8}of[ \\t]{1,8}(?:[Bb]irth|[Dd]eath|[Aa]dmission|[Dd]ischarge|[Ss]ervice))(?:[ \\t]{1,8}on)?[ \\t]{0,8}:?[ \\t]{0,8})(\\d{1,2}[/-]\\d{1,2}\\b)"),
            new Pii.Kind("age", "()(\\b" + OVER_89 + "[ \\t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{0,8}[Oo]ld)?\\b)"),
            new Pii.Kind("age", "(\\b[Aa]ged?[ \\t]{0,8}:?[ \\t]{0,8})(" + OVER_89 + "\\b)"),
            new Pii.Kind("address", "()(\\b\\d{1,6}[A-Za-z]?[ \\t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \\t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\\b\\.?)"),
            new Pii.Kind("address", "(\\b(?:(?:ZIP|[Zz]ip)(?:[ \\t]?[Cc]ode)?|[Pp]ost(?:al)?[ \\t]?[Cc]ode)[ \\t]{0,8}:?[ \\t]{0,8})(\\d{5}(?:-\\d{4})?\\b|[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]?\\d[A-Z]{2}\\b)"),
            new Pii.Kind("address", "()(\\b[A-Z]{2}[ \\t]{1,8}\\d{5}(?:-\\d{4})?\\b|\\b[A-Z]{1,2}\\d[A-Z\\d]?[ \\t]\\d[A-Z]{2}\\b)"),
            new Pii.Kind("address", "(\\b(?:[Cc]ity|[Tt]own|[Cc]ounty|[Pp]recinct)[ \\t]{0,8}[:=][ \\t]{0,8}|\\b(?:[Ll]ives?|[Ll]iving|[Rr]esides?|[Rr]esiding)[ \\t]{1,8}in[ \\t]{1,8})(" + CAPITALIZED + ")"),
            new Pii.Kind("address", "()(\\b(?:" + WORD + "[ \\t]{1,8}){1,3}(?:County|Parish|Borough)\\b)"),
            new Pii.Kind("name", "(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{1,8})(" + CAPITALIZED + ")"),
            new Pii.Kind("name", "(\\b(?:[Mm]y[ \\t]{1,8}name[ \\t]{1,8}is|[Mm]y[ \\t]{1,8}name's|[Nn]ame[ \\t]{1,8}is|[Cc]all[ \\t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{0,8}[Nn]ame[ \\t]{0,8}[:=]|[Pp]atient[ \\t]{0,8}[:=]|[Ss]urname[ \\t]{0,8}[:=]?)[ \\t]{0,8})(" + NAME + ")"),
            new Pii.Kind("name", "(\\b(?:I[ \\t]{1,8}am|I'm|I\\u2019m|[Tt]his[ \\t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{1,8}you)[ \\t]{0,8},?[ \\t]{1,8})(" + CAPITALIZED + ")"));

    private record Compiled(Pattern pattern, String replacement) {}

    private static final List<Compiled> COMPILED = KINDS.stream()
            .map(k -> new Compiled(Pii.compile(k.pattern()), "$1[redacted:" + k.label() + "]"))
            .toList();

    /** A value under one of these keys is the identifier itself, whatever it reads as. */
    private record Key(String label, Pattern pattern) {}

    private static final List<Key> KEYS = List.of(
            new Key("name", Pattern.compile("(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)?name|patient)")),
            new Key("date", Pattern.compile("(?:dob|dod|dateofbirth|birthdate|birthday|dateofdeath|deathdate|admissiondate|admitdate|dischargedate)")),
            new Key("address", Pattern.compile("(?:(?:home|mailing|street)?address(?:line\\d?)?|street|city|town|county|precinct|zip|zipcode|postalcode|postcode|latitude|longitude|lat|lng|lon|geo|geolocation|coordinates)")),
            new Key("phone", Pattern.compile("(?:phone|phonenumber|telephone|tel|mobile|mobilenumber|cellphone)")),
            new Key("fax", Pattern.compile("(?:fax|faxnumber)")),
            new Key("email", Pattern.compile("(?:email|emailaddress)")),
            new Key("ssn", Pattern.compile("(?:ssn|socialsecuritynumber)")),
            new Key("mrn", Pattern.compile("(?:mrn|medicalrecordnumber|patientid|nhsnumber)")),
            new Key("health-plan", Pattern.compile("(?:memberid|membernumber|policynumber|policyid|insuranceid|insurancenumber|subscriberid|groupnumber|beneficiaryid|healthplanid|mbi|medicareid|medicaidid|claimnumber|claimid)")),
            new Key("account", Pattern.compile("(?:accountnumber|acctnumber|bankaccount|iban|cardnumber)")),
            new Key("license", Pattern.compile("(?:licen[cs]enumber|drivers?licen[cs]e|passport|passportnumber|certificatenumber|npi|dea)")),
            new Key("vehicle", Pattern.compile("(?:vin|licen[cs]eplate|plate|platenumber|vehicleid)")),
            new Key("device", Pattern.compile("(?:serial|serialnumber|deviceid|udi|imei|macaddress)")),
            new Key("ip", Pattern.compile("(?:ip|ipaddress)")),
            new Key("biometric", Pattern.compile("(?:fingerprint|voiceprint|faceprint|biometric|biometrics)")),
            new Key("photo", Pattern.compile("(?:photo|photograph|picture|avatar|headshot|selfie|portrait|profilephoto|profilepicture)")),
            new Key("id", Pattern.compile("(?:username|nationalid|governmentid|taxid)")));
    private static final Pattern KEY_SEPARATORS = Pattern.compile("[ _-]");
    private static final Pattern JSON_KEY = Pattern.compile("\"([A-Za-z][A-Za-z0-9_ -]{0,39})\"[ \\t\\r\\n]*:[ \\t\\r\\n]*");
    private static final Set<String> LEFT = Set.of("", "\"\"", "null", "true", "false");

    /**
     * A bare {@code name} stays where it names a tool, a function, an error or a signal: in an object that also
     * holds one of TOOL_KEYS with an object under it (or a string under {@code arguments}), or a type in TOOL_TYPES,
     * or that sits under one of NAMING. Every other is a person's: a plain value beside a name is as likely an
     * intake form's answer as a tool's.
     */
    private static final Set<String> TOOL_KEYS = Set.of("arguments", "input", "parameters", "args", "input_schema", "inputSchema", "response");
    private static final Set<String> TOOL_TYPES = Set.of("function", "tool", "tool_use", "function_call", "tool-call");
    private static final Set<String> NAMING = Set.of("error", "function", "signals");

    private Health() {}

    /** The label a value under this key is masked whole as, or null. Keys compare without case, "_", "-" or spaces. */
    static String keyed(String key) {
        if (key == null || key.length() > 40) {
            return null;
        }
        String plain = plain(key);
        return KEYS.stream().filter(k -> k.pattern().matcher(plain).matches()).map(Key::label).findFirst().orElse(null);
    }

    /** As {@link #keyed(String)}, but a bare name in an object that names a tool is no person's; namesTool is asked only then. */
    static String keyed(String key, BooleanSupplier namesTool) {
        String label = keyed(key);
        return bareName(label, key) && namesTool.getAsBoolean() ? null : label;
    }

    private static boolean bareName(String label, String key) {
        return "name".equals(label) && plain(key).equals("name");
    }

    /** Whether an object of plain data, found under the key {@code at}, names a tool, a function, an error or a signal. */
    static boolean namesTool(Map<?, ?> holder, String at) {
        Object type = holder.get("type");
        return naming(at) || type instanceof String t && TOOL_TYPES.contains(t)
                || TOOL_KEYS.stream().anyMatch(k -> toolValue(k, holder.get(k)));
    }

    private static boolean toolValue(String key, Object value) {
        return value instanceof Map || key.equals("arguments") && value instanceof String;
    }

    /** {@link #toolValue} for JSON text, read from the first character of the value. */
    private static boolean toolStart(String key, String text, int at) {
        char c = at < text.length() ? text.charAt(at) : 0;
        return c == '{' || key.equals("arguments") && c == '"';
    }

    /** Whether an object under this key names what it holds: an error, a function, a signal. */
    static boolean naming(String at) {
        return at != null && NAMING.contains(at);
    }

    private static String plain(String key) {
        return KEY_SEPARATORS.matcher(key).replaceAll("").toLowerCase(Locale.ROOT);
    }

    /** Masks one string of words already scrubbed. A text too deep for the regex engine goes whole. */
    static String mask(String text) {
        if (text.length() < 2) {
            return text;
        }
        try {
            String out = keyedText(text);
            for (Compiled c : COMPILED) {
                out = c.pattern().matcher(out).replaceAll(c.replacement());
            }
            return out;
        } catch (StackOverflowError tooDeep) {
            return Mask.UNREADABLE;
        }
    }

    /**
     * JSON written out as text (a tool's arguments, say): the value under a key {@link #keyed} names goes whole
     * as {@code "[redacted:<label>]"}, a string, a number, or an object or a list with all it holds. A value
     * cut short runs to the end of the text, and that goes too. Empty strings, null, true and false stay. A bare
     * name stays where {@link #toolNames} finds it names a tool.
     */
    private static String keyedText(String text) {
        Matcher m = JSON_KEY.matcher(text);
        StringBuilder out = null;
        Set<Integer> tools = null;
        int from = 0;
        for (int at = 0; m.find(at); ) {
            String label = keyed(m.group(1));
            if (bareName(label, m.group(1))) {
                tools = tools == null ? toolNames(text) : tools;
                label = tools.contains(m.start()) ? null : label;
            }
            at = m.end();
            if (label == null) {
                continue;
            }
            int end = valueEnd(text, at);
            if (LEFT.contains(text.substring(at, end))) {
                continue;
            }
            if (out == null) {
                out = new StringBuilder(text.length());
            }
            out.append(text, from, at).append("\"[redacted:").append(label).append("]\"");
            from = at = end;
        }
        return out == null ? text : out.append(text, from, text.length()).toString();
    }

    /** Where the JSON value at {@code at} ends, or the end of the text for one cut short. */
    private static int valueEnd(String text, int at) {
        char open = at < text.length() ? text.charAt(at) : 0;
        if (open == '"') {
            for (int i = at + 1; i < text.length(); i++) {
                char c = text.charAt(i);
                if (c == '\\') {
                    i++;
                } else if (c == '"') {
                    return i + 1;
                }
            }
            return text.length();
        }
        if (open == '{' || open == '[') {
            int depth = 0;
            for (int i = at; i < text.length(); i++) {
                char c = text.charAt(i);
                if (c == '"') {
                    i = valueEnd(text, i) - 1;
                } else if (c == '{' || c == '[') {
                    depth++;
                } else if ((c == '}' || c == ']') && --depth == 0) {
                    return i + 1;
                }
            }
            return text.length();
        }
        int i = at;
        while (i < text.length() && ",}] \t\r\n".indexOf(text.charAt(i)) < 0) {
            i++;
        }
        return i;
    }

    /** One object JSON text opens: where its bare names stand, and whether it names a tool. */
    private static final class Opened {
        final List<Integer> names = new ArrayList<>();
        boolean tool;

        void close(Set<Integer> found) {
            if (tool) {
                found.addAll(names);
            }
        }
    }

    /**
     * Where JSON text names a tool: the position of each bare "name" key whose object holds one of TOOL_KEYS with
     * an object after it (or a string after {@code arguments}), or a type in TOOL_TYPES. Braces are counted
     * outside strings; a name this reading misses is a person's.
     */
    static Set<Integer> toolNames(String text) {
        Set<Integer> found = new HashSet<>();
        Deque<Opened> open = new ArrayDeque<>();
        open.push(new Opened());
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '{') {
                open.push(new Opened());
            } else if (c == '}') {
                if (open.size() > 1) {
                    open.pop().close(found);
                }
            } else if (c == '"') {
                int end = valueEnd(text, i);
                int colon = after(text, end);
                if (colon < text.length() && text.charAt(colon) == ':') {
                    String key = text.substring(i + 1, end - 1);
                    Opened o = open.peek();
                    if (plain(key).equals("name")) {
                        o.names.add(i);
                    } else if (TOOL_KEYS.contains(key)) {
                        o.tool |= toolStart(key, text, after(text, colon + 1));
                    } else if (key.equals("type")) {
                        o.tool |= TOOL_TYPES.contains(stringAt(text, after(text, colon + 1)));
                    }
                }
                i = end - 1;
            }
        }
        open.forEach(o -> o.close(found));
        return found;
    }

    private static int after(String text, int i) {
        while (i < text.length() && " \t\r\n".indexOf(text.charAt(i)) >= 0) {
            i++;
        }
        return i;
    }

    private static String stringAt(String text, int i) {
        if (i >= text.length() || text.charAt(i) != '"') {
            return "";
        }
        return text.substring(i + 1, Math.max(i + 1, valueEnd(text, i) - 1));
    }
}
