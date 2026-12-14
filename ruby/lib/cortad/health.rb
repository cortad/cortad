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

    HEALTH = [
      ["url", %q{()(\b(?:[Hh][Tt][Tt][Pp][Ss]?://|www\.)[^ \t\r\n"'<>]{0,2048}[^ \t\r\n"'<>.,;:!?)\]])}],
      ["id", '(\b(?:MRN|NHS|NPI|VIN|[Mm]edical[ \t]{1,8}[Rr]ecord|[Mm]ember|[Pp]olicy|[Aa]ccount|[Aa]cct|[Ll]icen[cs]e|[Pp]atient|[Cc]laim|[Ss]ubscriber|[Bb]eneficiary|[Ii]nsurance|[Hh]ealth[ \t]{1,8}[Pp]lan|[Cc]ertificate|[Ss]erial|[Pp]late)(?:[ \t]{0,8}(?:ID|Id|id|[Nn]o\.?|[Nn]umber|#))?[ \t]{0,8}[:#=]?[ \t]{0,8})(\d[A-Za-z0-9-]{2,40}|[A-Za-z]{1,4}-?\d[A-Za-z0-9-]{1,40})'],
      ["id", '()(\b[A-Za-z]{0,3}\d{6,}\b)'],
      ["date", '()(\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}(?:T\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b)'],
      ["date", "()(\\b(?:#{MONTH}[ \\t]{1,8}#{DAY}(?:,?[ \\t]{1,8}\\d{4})?|#{DAY}[ \\t]{1,8}(?:of[ \\t]{1,8})?#{MONTH}(?:,?[ \\t]{1,8}\\d{4})?|#{MONTH},?[ \\t]{1,8}\\d{4})\\b)"],
      ["age", "()(\\b#{OVER_89}[ \\t-]{0,8}(?:[Yy]ears?|[Yy]rs?|[Yy]/?[Oo])(?:[ \\t-]{0,8}[Oo]ld)?\\b)"],
      ["age", "(\\b[Aa]ged?[ \\t]{0,8}:?[ \\t]{0,8})(#{OVER_89}\\b)"],
      ["address", %q{()(\b\d{1,6}[A-Za-z]?[ \t]{1,8}(?:[A-Z0-9][A-Za-z0-9.'-]*[ \t]{1,8}){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Parkway|Pkwy|Highway|Hwy|Square|Sq|Circle|Cir|street|avenue|road|lane|drive|court|way|place)\b\.?)}],
      ["address", '(\b(?:(?:ZIP|[Zz]ip)(?:[ \t]?[Cc]ode)?|[Pp]ost(?:al)?[ \t]?[Cc]ode)[ \t]{0,8}:?[ \t]{0,8})(\d{5}(?:-\d{4})?\b|[A-Z]{1,2}\d[A-Z\d]?[ \t]?\d[A-Z]{2}\b)'],
      ["address", '()(\b[A-Z]{2}[ \t]{1,8}\d{5}(?:-\d{4})?\b|\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b)'],
      ["name", "(\\b(?:Mr|Mrs|Ms|Miss|Mx|[Dd]r|Prof|Mme|Mlle|Sr|Sra|Herr|Frau)\\.?[ \\t]{1,8})(#{CAPITALIZED})"],
      ["name", "(\\b(?:[Mm]y[ \\t]{1,8}name[ \\t]{1,8}is|[Mm]y[ \\t]{1,8}name's|[Nn]ame[ \\t]{1,8}is|[Cc]all[ \\t]{1,8}me|(?:[Ff]ull|[Ff]irst|[Ll]ast|[Mm]iddle|[Gg]iven|[Ff]amily|[Mm]aiden|[Pp]atient)?[ \\t]{0,8}[Nn]ame[ \\t]{0,8}[:=]|[Pp]atient[ \\t]{0,8}[:=]|[Ss]urname[ \\t]{0,8}[:=]?)[ \\t]{0,8})(#{NAME})"],
      ["name", "(\\b(?:I[ \\t]{1,8}am|I'm|I\\u2019m|[Tt]his[ \\t]{1,8}is|[Nn]amed|[Cc]alled|[Pp]atient|[Ss]on|[Dd]aughter|[Ww]ife|[Hh]usband|[Mm]other|[Ff]ather|[Bb]rother|[Ss]ister|[Mm]om|[Mm]um|[Dd]ad|[Pp]artner|[Cc]aregiver|[Cc]arer|[Gg]rand(?:mother|father|ma|pa)|[Ff]riend|[Nn]urse|[Dd]octor|[Hh]i|[Hh]ello|[Hh]ey|[Dd]ear|[Tt]hanks|[Tt]hank[ \\t]{1,8}you)[ \\t]{0,8},?[ \\t]{1,8})(#{CAPITALIZED})"]
    ].freeze

    # (?a) gives \b and \d what JavaScript gives them: ASCII alone.
    COMPILED = HEALTH.map { |label, pattern| [Regexp.new("(?a)#{pattern}"), "\\1[redacted:#{label}]"] }.freeze

    KEYS = [
      ["name", /(?a)\A(?:(?:first|last|full|middle|given|family|maiden|patient|legal|preferred|nick|sur|fore)name|patient)\z/],
      ["date", /(?a)\A(?:dob|dateofbirth|birthdate|birthday)\z/],
      ["address", /(?a)\A(?:address(?:line\d?)?|streetaddress|street|city|town|zip|zipcode|postalcode|postcode)\z/],
      ["id", /(?a)\A(?:mrn|medicalrecordnumber|nhsnumber|memberid|policynumber|insuranceid)\z/]
    ].freeze

    KEYED_TEXT = /("([A-Za-z][A-Za-z0-9_ -]{0,39})"[ \t]*:[ \t]*")([^"\\\n]+)/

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

    def health(text)
      return text if text.length < 2

      text = text.gsub(KEYED_TEXT) do |match|
        label = keyed(Regexp.last_match(2))
        label ? "#{Regexp.last_match(1)}[redacted:#{label}]" : match
      end
      COMPILED.reduce(text) { |out, (pattern, to)| out.gsub(pattern, to) }
    end

    # Adds what Cortad.hide was given to a turn's set of hidden words.
    def hide(words, phrases)
      phrases.flatten.each do |phrase|
        next unless phrase.is_a?(String) && words.size < MOST_HIDDEN

        trimmed = trim(Text.utf8(phrase))[0, LONGEST]
        words << trimmed unless trimmed.empty?
      end
      words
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
