require "json"
require_relative "health"
require_relative "text"

module Cortad
  # Secrets and personal identifiers, masked in every word a turn carries before it leaves the app:
  # the list js/pii.mjs holds, in its order, each pattern as written there.
  module Mask
    PII = [
      ["key", '-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]{0,8192}?-----END [A-Z ]{0,40}PRIVATE KEY-----'],
      ["jwt", '\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}'],
      ["aws", '\b(?:AKIA|ASIA|AIDA|AROA|AGPA)[0-9A-Z]{16}\b'],
      ["github", '\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b'],
      ["slack", '\bxox[abposr]-[A-Za-z0-9-]{10,}'],
      ["gcp", '\bAIza[0-9A-Za-z_-]{35}\b'],
      ["apikey", '\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}'],
      ["auth", '\b[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z0-9._~+/=-]{12,}'],
      ["url-cred", '(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}://[^\s/@:]{1,256}:[^\s/@]{1,256}@'],
      ["email", '(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}\b'],
      ["ssn", '\b\d{3}-\d{2}-\d{4}\b'],
      ["card", '\b\d(?:[ -]?\d){12,18}\b'],
      ["iban", '\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b'],
      ["phone", '\+\d[\d ()-]{6,}\d|\b\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\b0[1-9](?:[ -]?\d){7,10}\b'],
      ["ip", '\b\d{1,3}(?:\.\d{1,3}){3}\b'],
      ["token", "[A-Za-z0-9_-]{32,}"]
    ].freeze

    LABELS = PII.map(&:first).freeze

    # JavaScript's \s also matches these; Ruby's, under (?a), is ASCII only.
    SPACES = '\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'

    # Private key blocks are found by a linear scan (private_keys): the expression for them tries the whole
    # of its 8 KiB window from every marker, and text made of markers costs fifteen times as much as any other.
    # Their place in the alternation stays, matching nothing, so each group keeps its label's index.
    HEAD = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/
    TAIL = /-----END [A-Z ]{0,40}PRIVATE KEY-----/
    MOST_KEY = 8192
    MOST_ADDRESS = 4096

    # (?a) gives \b the boundaries JavaScript and Go give it: ASCII word characters only.
    def self.alternative(label, pattern)
      return "(?!)" if label == "key"

      pattern.gsub('\s+', "[\\s#{SPACES}]+").gsub('[^\s', "[^\\s#{SPACES}")
    end

    def self.alternation(kinds) = kinds.map { |label, pattern| "(#{alternative(label, pattern)})" }.join("|")

    ANY = Regexp.new("(?a)#{alternation(PII)}")
    AFTER_CARD = PII.drop(LABELS.index("card") + 1).freeze
    # \G holds a match to the offset byteindex starts from.
    AT_START = Regexp.new("(?a)\\G(?:#{alternation(AFTER_CARD)})")

    # Names whose values are ids, digests and kinds a mask must never touch (js/encode.mjs). `user` is not
    # one: in a provider's body it is the app's own name for a person, often an email.
    KEEP = %w[id conversation model provider host role type finish method kind name tool_call_id
              tool_use_id call_id toolUseId object finish_reason stop_reason finishReason event index item_id
              response_id previous_response_id responseId modelVersion status system_fingerprint].to_h { [_1, true] }.freeze

    # The one pattern a kept name's value still goes through: an id or a name can be an address, and
    # masking one leaves every other id as the evaluation needs it.
    EMAIL = Regexp.new("(?a)#{PII.assoc('email')[1]}")

    MOST_KEYS = 10_000

    # How one turn's strings are masked: PII alone, or with Health's list after it, and the words the app
    # hid on the turn. A kept name's value loses emails and hidden words alone; with health on, everything
    # under a key Health.keyed names goes whole, numbers too. With either, keys are masked as words, each
    # once a turn.
    Clean = Struct.new(:health, :hide) do
      def scrub(text)
        out = Mask.scrub(text)
        out = Health.health(out) if health
        hide ? hide.call(out) : out
      end

      def kept(text)
        out = Mask.emails(text)
        hide ? hide.call(out) : out
      end

      def label(key, holder = nil, at = nil) = health ? Health.keyed_in(key, holder, at) : nil

      def keys? = health || !hide.nil?

      def key(text)
        seen = (@keys ||= {})
        seen.fetch(text) { seen.size < MOST_KEYS ? (seen[text] = scrub(text)) : scrub(text) }
      end
    end

    PLAIN = Clean.new(false, nil).freeze

    # A phone match that is exactly dd-mm-yyyy and an hour, followed by a ":", is a date and its time, as in
    # 05-11-2026 09:15. 07-92-004566 is masked.
    DATE_HOUR = /\A[0-9]{2}-[0-9]{2}-[0-9]{4} [0-9]{1,2}\z/

    module_function

    def cleaner(health, words) = Clean.new(health, Health.hidden(words))

    def emails(text) = Text.utf8(text).gsub(EMAIL, "[redacted:email]")

    # One string of words, masked.
    def scrub(text)
      text = Text.utf8(text)
      return text if text.length < 7

      text = private_keys(text)
      out = +""
      last = 0
      spans(text) do |label, start, stop|
        out << text.byteslice(last, start - last) << "[redacted:#{label}]"
        last = stop
      end
      out << text.byteslice(last, text.bytesize - last)
    end

    # Each span of text to mask, in order: its label and byte offsets, with spans that overlap joined under
    # the first one's label.
    def spans(text)
      open = nil
      candidates(text) do |label, start, stop|
        if open && start < open[2]
          open[2] = stop if stop > open[2]
          next
        end
        yield(*open) if open
        open = [label, start, stop]
      end
      yield(*open) if open
    end

    # Each span found in text, in order of where it starts. A card candidate that fails the Luhn check is
    # not masked as a card. The kinds after card are tried at its start, and the scan goes on from the first
    # separator inside it, so a number at its start or inside it is still found, as in 415-555-0100 1234,
    # order 12345 123-45-6789 and on 05-12-2026 07 92 00 45 66. Spans that overlap are masked as one, under
    # the label of the first, so a date written right before a number can be masked with it:
    # on 05-12-2026 07 92 00 45 66 gives on [redacted:phone].
    def candidates(text)
      at = 0
      while text.byteindex(ANY, at)
        found = Regexp.last_match
        label = label_of(PII, found)
        start, stop = found.byteoffset(0)
        at = stop
        if label == "card" && !luhn?(found[0])
          if text.byteindex(AT_START, start)
            first = Regexp.last_match
            kind = label_of(AFTER_CARD, first)
            yield kind, *first.byteoffset(0) if masked?(kind, text, *first.byteoffset(0))
          end
          at = start + (found[0].index(/[ -]/) || found[0].length)
        elsif masked?(label, text, start, stop)
          yield label, start, stop
        end
      end
    end

    def label_of(kinds, found) = kinds[(1..kinds.length).find { |i| found[i] } - 1][0]

    # Whether a match is masked: any but a phone match that is part of a number or a date.
    def masked?(label, text, start, stop)
      label != "phone" || !(inside_number?(text, start) || date_and_time?(text, start, stop))
    end

    def date_and_time?(text, start, stop)
      text.getbyte(stop) == 0x3A && DATE_HOUR.match?(text.byteslice(start, stop - start))
    end

    # A phone match that starts with 0 right after a digit and a ".", as the fraction of 0.0123456789
    # does, is the rest of a number and is left as it is. Anything else, "Tel.0792004566" included, is masked.
    def inside_number?(text, at)
      return false if at < 2 || text.getbyte(at) != 0x30 || text.getbyte(at - 1) != 0x2E

      text.getbyte(at - 2).between?(0x30, 0x39)
    end

    # Every private key block of up to MOST_KEY characters, masked.
    def private_keys(text)
      return text unless text.include?("-----BEGIN ")

      out = +""
      from = 0
      stop = nil
      while (head = HEAD.match(text, from))
        stop = TAIL.match(text, head.end(0)) unless stop && stop.begin(0) >= head.end(0)
        break unless stop

        if stop.begin(0) - head.end(0) <= MOST_KEY
          out << text[from...head.begin(0)] << "[redacted:key]"
          from = stop.end(0)
        else
          out << text[from...head.end(0)]
          from = head.end(0)
        end
      end
      out << text[from..]
    end

    def luhn?(digits)
      sum = 0
      double = false
      digits.each_char.reverse_each do |char|
        next unless char.between?("0", "9")

        value = char.to_i
        if double
          value *= 2
          value -= 9 if value > 9
        end
        sum += value
        double = !double
      end
      (sum % 10).zero?
    end

    # A body as it crossed the network: JSON value by value, each event of a stream or line of NDJSON
    # the same way, anything else as words.
    def body(bytes, type, clean = PLAIN)
      return "" if bytes.empty?

      text = Text.utf8(bytes)
      trimmed = text.strip
      json = (json(trimmed, clean) if trimmed.start_with?("{", "["))
      return json if json

      lines = trimmed.start_with?("data:", "event:", "{") || type.include?("event-stream") || type.include?("ndjson")
      lines ? text.split("\n", -1).map { line(_1, clean) }.join("\n") : clean.scrub(text)
    end

    def line(line, clean = PLAIN)
      payload = line
      prefix = ""
      if line.start_with?("data:")
        prefix = "data:"
        payload = line[5..]
        if payload.start_with?(" ")
          prefix = "data: "
          payload = payload[1..]
        end
      elsif line.empty? || line.start_with?("event:", "id:", ":")
        return line
      end
      trimmed = payload.chomp("\r")
      json = json(trimmed, clean)
      json ? "#{prefix}#{json}#{payload[trimmed.length..]}" : prefix + clean.scrub(payload)
    end

    # A decimal number as it was written, so it leaves as it came: 1.50 stays 1.50 and 1e999 is not infinity.
    Number = Struct.new(:text) do
      def to_json(*) = text
    end

    # JSON masked value by value, or nil when the text is not JSON.
    def json(text, clean = PLAIN)
      JSON.generate(masked(JSON.parse(text, decimal_class: Number), "", clean))
    rescue JSON::ParserError, JSON::NestingError, JSON::GeneratorError
      nil
    end

    # A short text a turn carries (a host, a path): masked, then cut to most characters. A secret is masked
    # before the cut so that no half of one is left, and at most MOST_ADDRESS characters are ever read.
    def bounded(text, most, clean = PLAIN)
      clean.scrub(Text.utf8(text)[0, MOST_ADDRESS])[0, most]
    end

    DATA_URL = %r{\Adata:[\w/+.-]+;base64,}
    BASE64 = %r{\A[A-Za-z0-9+/=\s]+\z}

    # An image or a sound sent inline, as its size: its bytes never leave the app, as the npm package's
    # capture reads them (js/capture/read.mjs).
    def inline(value, key)
      return unless value.length > 2048 && (DATA_URL.match?(value) || (key == "data" && BASE64.match?(value[0, 2048])))

      "[inline #{(value.length * 3 / 4.0 / 1024).round} KB]"
    end

    # at: the key the value stands under, which a list hands on to what it holds.
    def masked(value, key, clean = PLAIN, at = key)
      case value
      when String then inline(value, key) || (KEEP[key] ? clean.kept(value) : clean.scrub(value))
      when Hash then object(value, clean) { |k, v| (label = clean.label(k, value, at)) ? whole(v, label, clean, k) : masked(v, k, clean) }
      when Array then value.map { masked(_1, "", clean, at) }
      else value
      end
    end

    # Everything under a key Health.keyed names, kept names too. A keyed key further down gives its own label.
    def whole(value, label, clean = PLAIN, at = nil)
      case value
      when "" then value
      when String, Integer, Float, Number then "[redacted:#{label}]"
      when Hash then object(value, clean) { |k, v| whole(v, Health.keyed_in(k, value, at) || label, clean, k) }
      when Array then value.map { whole(_1, label, clean, at) }
      else value
      end
    end

    # A hash with each value as the block gives it and, where the turn masks keys, each key masked too.
    def object(hash, clean)
      used = clean.keys? ? {} : nil
      hash.each_with_object({}) { |(k, v), out| out[used ? key_of(clean, k, used) : k] = yield(k, v) }
    end

    # A key masked as words are, but a kept name; two keys of one object masked alike are told apart by a count.
    def key_of(clean, key, used)
      name = key.to_s
      masked = KEEP[name] ? name : clean.key(name)
      out = masked
      n = 2
      while masked != name && used[out]
        out = "#{masked} #{n}"
        n += 1
      end
      used[out] = true
      masked == name ? key : out
    end
  end
end
