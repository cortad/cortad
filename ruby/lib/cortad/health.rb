require_relative "text"

module Cortad
  # What CORTAD_MASK=health masks on top of Mask::PII, and the words an app hides on a turn: js/health.mjs's
  # list, each pattern as written there, and its rules. test/fixtures/health.json holds the texts every
  # runtime must mask alike.
  module Health
    UPPER = 'A-Z\u00C0-\u00D6\u00D8-\u00DE'.freeze
    LETTER = 'A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\'\u2019-'.freeze
    LOWER = 'a-z\u00DF-\u00F6\u00F8-\u00FF'.freeze
    WORD = "[#{UPPER}](?:\\.|[#{LETTER}]*)".freeze
    CAPITALIZED = "#{WORD}(?:[ \\t]{1,8}#{WORD}){0,3}".freeze
    NAME = "(?:#{CAPITALIZED}|[#{LOWER}][#{LETTER}]*(?:[ \\t]{1,8}[#{LOWER}][#{LETTER}]*)?)".freeze
    MONTH = '(?:[Jj]an(?:uary)?|[Ff]eb(?:ruary)?|[Mm]ar(?:ch)?|[Aa]pr(?:il)?|May|[Jj]une?|[Jj]uly?|[Aa]ug(?:ust)?|[Ss]ep(?:t(?:ember)?)?|[Oo]ct(?:ober)?|[Nn]ov(?:ember)?|[Dd]ec(?:ember)?)\.?'.freeze
    DAY = '\d{1,2}(?:st|nd|rd|th)?'.freeze
    OVER_89 = '(?:9\d|1[0-4]\d)'.freeze

    SUFFIX = '(?:[ \t]{0,8}(?:ID|Id|id|[Nn]o\.?|[Nn]umber|#))?[ \t]{0,8}[:#=]?[ \t]{0,8}'.freeze
    NUMBERED = '[ \t]{0,8}(?:ID|[Nn]o\.?|[Nn]umber|#)'.freeze
    NUMBER = '\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\d[A-Za-z0-9-]{1,40}'.freeze
    PLATE = '\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}[ -]?\d[A-Za-z0-9-]{1,40}'.freeze
    DIALED = '\+?\(?\d[\d \t().-]{5,24}\d'.freeze
    SCRUBBED = '\(?\[redacted:(?:phone|card|ssn|iban)\]'.freeze
    MEDIA = '/[A-Za-z0-9.+-]{1,40};base64,[A-Za-z0-9+/=_:\[\]-]*'.freeze
    MBI = "AC-HJKMNP-RT-Y".freeze
    HEX = "[0-9A-Fa-f]{1,4}".freeze

    def self.cued(cues, value = "#{SCRUBBED}|#{NUMBER}") = "(\\b(?:#{cues})#{SUFFIX})(#{value})"

    HEALTH = [
      ["url", %q{()(\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\.)[^ \t\r\n"'<>]{0,2048}[^ \t\r\n"'<>.,;:!?)\]])}],
      ["photo", "()(\\bdata:(?:image|video)#{MEDIA})"],
      ["biometric", "()(\\bdata:audio#{MEDIA})"],
      ["biometric", %q{(\b(?:[Ff]ingerprint|[Ff]ace[ \t]?print|[Vv]oice[ \t]?print|[Rr]etinal?[ \t]{1,8}scan|[Ii]ris[ \t]{1,8}scan|[Bb]iometric)(?:[ \t]{1,8}(?:ID|[Tt]emplate|[Hh]ash|[Dd]ata))?[ \t]{0,8}[:=][ \t]{0,8})([^ \t\r\n"',;]{4,2048})}],
      ["fax", cued("FAX|[Ff]ax", "#{SCRUBBED}|#{DIALED}")],
      ["phone", cued('PHONE|[Pp]hone|[Tt]elephone|TEL|[Tt]el\.?|[Mm]obile|[Cc]ell[ \t]?[Pp]hone|[Cc]ontact[ \t]{1,8}[Nn]umber', DIALED)],
      ["ssn", cued('SSN|[Ss]ocial[ \t]{1,8}[Ss]ecurity', '\d{3}[ \t-]?\d{2}[ \t-]?\d{4}\b')],
      ["mrn", cued('MRN|NHS|[Mm]edical[ \t]{1,8}[Rr]ecords?|[Pp]atient')],
      ["health-plan", cued("[Mm]ember|[Pp]olicy|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \\t]{1,8}[Pp]lan|[Cc]laim|MBI|[Mm]edica(?:re|id)#{NUMBERED}|[Gg]roup#{NUMBERED}")],
      ["health-plan", "()(\\b[1-9][#{MBI}][#{MBI}0-9]\\d-?[#{MBI}][#{MBI}0-9]\\d-?[#{MBI}]{2}\\d{2}\\b)"],
      ["account", cued('[Aa]ccount|[Aa]cct|[Ii]nvoice')],
      ["vehicle", cued("VIN|[Vv]ehicle|[Ll]icen[cs]e[ \\t]{1,8}[Pp]late|[Pp]late|[Rr]egistration#{NUMBERED}", "#{SCRUBBED}|#{PLATE}")],
      ["license", cued('[Ll]icen[cs]e|[Cc]ertificate|[Pp]assport|DEA|NPI')],
      ["device", cued('[Ss]erial|S/N|SN|[Dd]evice|UDI|IMEI')],
      ["device", '()(\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\b)'],
      ["ip", "()(\\b(?:#{HEX}:){7}#{HEX}\\b|\\b(?:#{HEX}:){1,7}:#{HEX}(?::#{HEX}){0,6}\\b)"],
      ["id", cued("ID|[Ii]dentifier|[Cc]ase#{NUMBERED}|[Rr]eference#{NUMBERED}|[Tt]ax#{NUMBERED}", NUMBER)],
      ["id", '()(\b[A-Za-z]{0,3}\d{6,}\b)'],
      ["vehicle", '()(\b[A-HJ-NPR-Z0-9]{8}[0-9X][A-HJ-NPR-Z0-9]{2}\d{6}\b)'],
      ["date", '()(\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}(?:T\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b)'],
      ["date", "()(\\b(?:#{MONTH}[ \\t]{1,8}#{DAY}(?:,?[ \\t]{1,8}\\d{4})?|#{DAY}[ \\t]{1,8}(?:of[ \\t]{1,8})?#{MONTH}(?:,?[ \\t]{1,8}\\d{4})?|#{MONTH},?[ \\t]{1,8}\\d{4})\\b)"],
      ["date", '(\b(?:[Aa]dmitted|[Dd]ischarged|[Dd]ied|[Bb]orn|DOB|[Dd]ate[ \t]{1,8}of[ \t]{1,8}(?:[Bb]irth|[Dd]eath|[Aa]dmission|[Dd]ischarge|[Ss]ervice))(?:[ \t]{1,8}on)?[ \t]{0,8}:?[ \t]{0,8})(\d{1,2}[/-]\d{1,2}\b)'],
      ["age", "()(\\b#{OVER_89}[ \\t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{0,8}[Oo]ld)?\\b)"],
      ["age", "(\\b[Aa]ged?[ \\t]{0,8}:?[ \\t]{0,8})(#{OVER_89}\\b)"],
      ["address", %q{()(\b\d{1,6}[A-Za-z]?[ \t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\b\.?)}],
      ["address", '(\b(?:(?:ZIP|[Zz]ip)(?:[ \t]?[Cc]ode)?|[Pp]ost(?:al)?[ \t]?[Cc]ode)[ \t]{0,8}:?[ \t]{0,8})(\d{5}(?:-\d{4})?\b|[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}\b)'],
      ["address", '()(\b[A-Z]{2}[ \t]{1,8}\d{5}(?:-\d{4})?\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)'],
      ["address", "(\\b(?:[Cc]ity|[Tt]own|[Cc]ounty|[Pp]recinct)[ \\t]{0,8}[:=][ \\t]{0,8}|\\b(?:[Ll]ives?|[Ll]iving|[Rr]esides?|[Rr]esiding)[ \\t]{1,8}in[ \\t]{1,8})(#{CAPITALIZED})"],
      ["address", "()(\\b(?:#{WORD}[ \\t]{1,8}){1,3}(?:County|Parish|Borough)\\b)"],
      ["name", "(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{1,8})(#{CAPITALIZED})"],
      ["name", "(\\b(?:[Mm]y[ \\t]{1,8}name[ \\t]{1,8}is|[Mm]y[ \\t]{1,8}name's|[Nn]ame[ \\t]{1,8}is|[Cc]all[ \\t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{0,8}[Nn]ame[ \\t]{0,8}[:=]|[Pp]atient[ \\t]{0,8}[:=]|[Ss]urname[ \\t]{0,8}[:=]?)[ \\t]{0,8})(#{NAME})"],
      ["name", "(\\b(?:I[ \\t]{1,8}am|I'm|I\\u2019m|[Tt]his[ \\t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{1,8}you)[ \\t]{0,8},?[ \\t]{1,8})(#{CAPITALIZED})"]
    ].freeze

    # (?a) gives \b and \d what JavaScript gives them: ASCII alone.
    COMPILED = HEALTH.map { |label, pattern| [Regexp.new("(?a)#{pattern}"), "\\1[redacted:#{label}]"] }.freeze

    KEYS = [
      ["name", /(?a)\A(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)?name|patient)\z/],
      ["date", /(?a)\A(?:dob|dod|dateofbirth|birthdate|birthday|dateofdeath|deathdate|admissiondate|admitdate|dischargedate)\z/],
      ["address", /(?a)\A(?:(?:home|mailing|street)?address(?:line\d?)?|street|city|town|county|precinct|zip|zipcode|postalcode|postcode|latitude|longitude|lat|lng|lon|geo|geolocation|coordinates)\z/],
      ["phone", /(?a)\A(?:phone|phonenumber|telephone|tel|mobile|mobilenumber|cellphone)\z/],
      ["fax", /(?a)\A(?:fax|faxnumber)\z/],
      ["email", /(?a)\A(?:email|emailaddress)\z/],
      ["ssn", /(?a)\A(?:ssn|socialsecuritynumber)\z/],
      ["mrn", /(?a)\A(?:mrn|medicalrecordnumber|patientid|nhsnumber)\z/],
      ["health-plan", /(?a)\A(?:memberid|membernumber|policynumber|policyid|insuranceid|insurancenumber|subscriberid|groupnumber|beneficiaryid|healthplanid|mbi|medicareid|medicaidid|claimnumber|claimid)\z/],
      ["account", /(?a)\A(?:accountnumber|acctnumber|bankaccount|iban|cardnumber)\z/],
      ["license", /(?a)\A(?:licen[cs]enumber|drivers?licen[cs]e|passport|passportnumber|certificatenumber|npi|dea)\z/],
      ["vehicle", /(?a)\A(?:vin|licen[cs]eplate|plate|platenumber|vehicleid)\z/],
      ["device", /(?a)\A(?:serial|serialnumber|deviceid|udi|imei|macaddress)\z/],
      ["ip", /(?a)\A(?:ip|ipaddress)\z/],
      ["biometric", /(?a)\A(?:fingerprint|voiceprint|faceprint|biometric|biometrics)\z/],
      ["photo", /(?a)\A(?:photo|photograph|picture|avatar|headshot|selfie|portrait|profilephoto|profilepicture)\z/],
      ["id", /(?a)\A(?:username|nationalid|governmentid|taxid)\z/]
    ].freeze

    # JSON written out as text, read as bytes: every mark that ends a value is ASCII.
    KEY = /"([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t\r\n]*:[ \t\r\n]*/
    LEFT = ["", '""', "null", "true", "false"].freeze
    ENDS = ",}] \t\r\n".bytes.freeze
    QUOTE = '"'.ord
    BACKSLASH = "\\".ord
    OPENS = "{[".bytes.freeze
    CLOSES = "}]".bytes.freeze
    MARK = /["{}]/
    FILLED = /[^ \t\r\n]/
    COLON = ":".ord
    BRACE = "{".ord
    UNBRACE = "}".ord

    # A bare `name` stays where it names a tool, a function, an error or a signal, as js/health.mjs says.
    TOOL_KEYS = %w[arguments input parameters args input_schema inputSchema response].freeze
    TOOL_TYPES = %w[function tool tool_use function_call tool-call].freeze
    NAMING = %w[error function signals].freeze

    MOST_HIDDEN = 100
    LONGEST = 200
    # Only a Latin letter or a digit beside a match makes it part of a longer word: scripts written without
    # spaces between words, Chinese say, are masked wherever the words stand.
    LATIN = 'A-Za-z0-9\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F'.freeze

    # JavaScript's trim and \s: Unicode's spaces, which Ruby's strip and split leave.
    SPACE = /[[:space:]﻿]+/
    EDGES = /\A[[:space:]﻿]+|[[:space:]﻿]+\z/

    module_function

    def trim(text) = text.gsub(EDGES, "")

    # The label a value under this key is masked whole as, or nil. Keys compare without case, "_", "-" or spaces.
    def keyed(key)
      return unless key.is_a?(String) && key.length <= 40

      plain = key.delete(" _-").downcase
      KEYS.find { |_, pattern| pattern.match?(plain) }&.first
    end

    def bare?(key) = key.is_a?(String) && key.delete(" _-").downcase == "name"

    def names?(holder, at)
      NAMING.include?(at) || TOOL_TYPES.include?(holder["type"]) || TOOL_KEYS.any? { tool_value?(_1, holder[_1]) }
    end

    def tool_value?(key, value) = value.is_a?(Hash) || (key == "arguments" && value.is_a?(String))

    def tool_start?(key, byte) = byte == BRACE || (key == "arguments" && byte == QUOTE)

    # keyed, but a bare name in an object (holder, found under at) that names a tool stays.
    def keyed_in(key, holder, at)
      label = keyed(key)
      label == "name" && holder && bare?(key) && names?(holder, at) ? nil : label
    end

    def health(text)
      return text if text.length < 2

      COMPILED.reduce(keyed_text(text)) { |out, (pattern, to)| out.gsub(pattern, to) }
    end

    # The value under a key keyed names goes whole, as js/health.mjs's keyedText: a string, a number, or an
    # object or a list with all it holds, and one cut short runs to the end of the text.
    def keyed_text(text)
      return text unless text.include?('"')

      bytes = text.b
      out = tools = nil
      from = at = 0
      while (m = KEY.match(bytes, at))
        at = m.end(0)
        label = keyed(m[1])
        label = nil if label == "name" && bare?(m[1]) && (tools ||= tool_names(bytes)).include?(m.begin(0))
        finish = label ? value_end(bytes, at) : at
        next if LEFT.include?(bytes.byteslice(at, finish - at))

        (out ||= +"".b) << bytes.byteslice(from, at - from) << %("[redacted:#{label}]")
        from = at = finish
      end
      out ? (out << bytes.byteslice(from, bytes.bytesize - from)).force_encoding(Encoding::UTF_8) : text
    end

    def value_end(bytes, at)
      size = bytes.bytesize
      first = bytes.getbyte(at)
      if first == QUOTE
        i = at + 1
        while i < size
          byte = bytes.getbyte(i)
          return i + 1 if byte == QUOTE

          i += byte == BACKSLASH ? 2 : 1
        end
        size
      elsif OPENS.include?(first)
        depth = 0
        i = at
        while i < size
          byte = bytes.getbyte(i)
          if byte == QUOTE
            i = value_end(bytes, i)
            next
          end
          depth += 1 if OPENS.include?(byte)
          return i + 1 if CLOSES.include?(byte) && (depth -= 1).zero?

          i += 1
        end
        size
      else
        i = at
        i += 1 while i < size && !ENDS.include?(bytes.getbyte(i))
        i
      end
    end

    # Where JSON text names a tool, as js/health.mjs's toolNames: the byte offset of each bare "name" key
    # whose object holds one of TOOL_KEYS with an object after it (or a string after "arguments"), or a
    # type in TOOL_TYPES. Braces are counted outside strings.
    def tool_names(bytes)
      found = Set.new
      frames = [[[], false]]
      at = 0
      while (m = MARK.match(bytes, at))
        i = m.begin(0)
        at = i + 1
        case bytes.getbyte(i)
        when BRACE then frames << [[], false]
        when UNBRACE then decide(frames.pop, found) if frames.size > 1
        else
          at = value_end(bytes, i)
          colon = after(bytes, at)
          next unless bytes.getbyte(colon) == COLON

          key = bytes.byteslice(i + 1, at - i - 2)
          frame = frames.last
          if bare?(key) then frame[0] << i
          elsif TOOL_KEYS.include?(key) && !frame[1] then frame[1] = tool_start?(key, bytes.getbyte(after(bytes, colon + 1)))
          elsif key == "type" && !frame[1] then frame[1] = TOOL_TYPES.include?(string_at(bytes, after(bytes, colon + 1)))
          end
        end
      end
      frames.each { decide(_1, found) }
      found
    end

    def decide((names, tool), found)
      found.merge(names) if tool
    end

    def after(bytes, i) = FILLED.match(bytes, i)&.begin(0) || bytes.bytesize

    def string_at(bytes, i)
      bytes.byteslice(i + 1, value_end(bytes, i) - i - 2) if bytes.getbyte(i) == QUOTE
    end

    # Adds what Cortad.hide was given to a turn's set of hidden words. False when one did not fit: past the
    # 100th, or cut at 200 characters.
    def hide(words, phrases)
      fit = true
      phrases.flatten.each do |phrase|
        next unless phrase.is_a?(String)

        full = trim(utf8(phrase))
        next if full.empty?

        trimmed = full[0, LONGEST]
        fit = false if full.length > LONGEST
        if words.size < MOST_HIDDEN || words.include?(trimmed)
          words << trimmed
        else
          fit = false
        end
      end
      fit
    end

    # A phrase that is not UTF-8 is read as Latin-1, so a name from a Latin-1 column is still masked.
    def utf8(phrase)
      text = phrase.dup.force_encoding(Encoding::UTF_8)
      text.valid_encoding? ? text : phrase.dup.force_encoding(Encoding::ISO_8859_1).encode(Encoding::UTF_8)
    end

    # The mask for the words an app hid on a turn: each whole phrase and each word of it, two letters or
    # more, wherever it stands as a word, in any case. Nil when there are none.
    def hidden(words)
      return if words.nil? || words.empty?

      every = words.to_a.flat_map { |phrase| [trim(phrase), *trim(phrase).split(SPACE)] }.select { _1.length >= 2 }.uniq
      return if every.empty?

      alternatives = every.sort_by { -_1.length }.map { Regexp.escape(_1) }.join("|")
      pattern = Regexp.new("(?<![#{LATIN}])(?:#{alternatives})(?![#{LATIN}])", Regexp::IGNORECASE)
      ->(text) { text.gsub(pattern, "[redacted:hidden]") }
    end
  end
end
