require "json"
require "openssl"
require "zlib"
require_relative "mask"
require_relative "match"
require_relative "text"
require_relative "traits"

module Cortad
  # A finished turn as it crosses the wire: bodies decoded and masked, the person and the conversation as
  # the digests every Cortad runtime makes of them.
  module Encode
    MOST_INFLATED = 16 << 20
    MOST_HOST = 255
    MOST_PATH = 1024

    module_function

    # The turn is finished: nothing writes to it but a call that is still open, which locks its own bytes.
    def raw(turn, key, health = false)
      clean = Mask.cleaner(health, turn.hidden)
      out = { id: turn.id }
      person(turn, out, key, clean)
      conversation(turn, out, key)
      out[:start] = turn.start
      out[:end] = turn.end if turn.end.positive?
      out[:status] = turn.status if turn.status.positive?
      out[:aborted] = true if turn.aborted
      out[:error] = problem(turn.failure, clean) if turn.failure
      out[:visit] = turn.visit if turn.visit
      release = Cortad.wire&.release
      out[:release] = Text.utf8(release) if release
      out[:mask] = "health" if health
      delivered(turn, out, clean)
      turn.take_body
      calls, steps = turn.calls.map { call(_1, clean) }.partition { _1.key?(:sent) }
      steps = turn.steps.map { step(_1, clean) } + steps
      out[:calls] = calls
      out[:steps] = steps unless steps.empty?
      out
    end

    def delivered(turn, out, clean)
      text = turn.take_delivered
      return if text.empty?

      type = turn.delivered_type.to_s
      out[:delivered] = { type: Text.utf8(type), text: Mask.body(text, type, clean) }
    end

    # What the app's id for a person or a conversation leaves as: an HMAC keyed with the API key, of which
    # Cortad keeps only the SHA-256, so no one there can test a guessed id (an email, a phone number).
    def digest(key, kind, id) = OpenSSL::HMAC.hexdigest("SHA256", key, "cortad:#{kind}:#{id}")

    def person(turn, out, key, clean)
      return unless turn.user

      out[:user] = digest(key, "user", turn.user)
      out[:user_source] = turn.user_source
      traits = Traits.for(turn.user)
      out[:properties] = Mask.object(traits, clean) { |k, v| trait(v, k.to_s, clean) } if traits
    end

    # A trait is words whatever its name, unless health is on and the name is one Health.keyed knows.
    def trait(value, name, clean)
      label = clean.label(name)
      label ? Mask.whole(value, label, clean) : Mask.masked(value, "", clean)
    end

    def conversation(turn, out, key)
      return unless turn.conversation

      out[:conversation] = digest(key, "conversation", turn.conversation)
      out[:conversation_source] = turn.conversation_source
    end

    # A call whose body no model API reads goes as a step, its body never leaving.
    def call(call, clean = Mask::PLAIN)
      sent, got = call.take
      out = { host: Mask.bounded(call.host, MOST_HOST), path: Mask.bounded(call.path, MOST_PATH, clean), status: call.status }
      unless sent.empty? || Match.model_body?(call.path, sent)
        return { kind: "http", method: "POST", **out, start: call.start, end: call.end }
      end

      out[:type] = Text.utf8(call.type) unless call.type.empty?
      out[:sent] = Mask.body(sent, "application/json", clean)
      out[:got] = Mask.body(decoded(got, call.encoding), call.type, clean)
      out[:start] = call.start
      out[:first] = call.first if call.first.positive?
      out[:end] = call.end if call.end.positive?
      out[:error] = problem(call.failure, clean) if call.failure
      out
    end

    def step(step, clean = Mask::PLAIN)
      step.merge(host: Mask.bounded(step[:host], MOST_HOST), path: Mask.bounded(step[:path], MOST_PATH, clean))
    end

    def problem(failure, clean = Mask::PLAIN)
      { name: Text.utf8(failure[:name].to_s), message: clean.scrub(failure[:message].to_s) }
    end

    # A body the app received compressed, decompressed within the limit; one in an encoding the standard
    # library cannot read goes as nothing.
    def decoded(bytes, encoding)
      case encoding.strip.downcase
      when "", "identity" then bytes
      when "gzip", "x-gzip" then inflate(bytes, Zlib::MAX_WBITS + 16) || ""
      when "deflate" then inflate(bytes, Zlib::MAX_WBITS) || inflate(bytes, -Zlib::MAX_WBITS) || ""
      else ""
      end
    end

    def inflate(bytes, window)
      out = String.new(encoding: Encoding::BINARY)
      stream = Zlib::Inflate.new(window)
      stream.inflate(bytes) do |chunk|
        out << chunk
        break if out.bytesize >= MOST_INFLATED
      end
      out
    rescue Zlib::Error
      out.empty? ? nil : out
    ensure
      stream&.close
    end
  end
end
