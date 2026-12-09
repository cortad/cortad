require "json"
require "uri"
require_relative "text"

module Cortad
  # Who is talking and in which conversation, read when the request ends from what it already carries,
  # as the npm package reads it (js/infer.mjs). The body was kept only for this and is never sent.
  module Infer
    MOST_ID = 200
    CONVERSATION_KEYS = %w[conversationId conversation_id sessionId session_id chatId chat_id threadId thread_id
                           convoId convo_id].freeze
    IN_PATH = %r{/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|\z)}
    SESSIONS = /(?:\A|;\s*)(__session|__Secure-authjs\.session-token|authjs\.session-token|__Secure-next-auth\.session-token|next-auth\.session-token|sb-access-token|connect\.sid|sessionid|session|sid)=([^;]{8,})/
    VISIT = /\A[0-9a-f-]{8,64}\z/
    BEARER = /\Abearer /i

    Who = Struct.new(:user, :user_source, :conversation, :conversation_source, :visit)

    module_function

    # env is the Rack environment; json the bytes of its JSON body, if any were read.
    def request(env, json)
      body = parse(json)
      user, user_source = person(env, body)
      conversation, conversation_source = conversation(env, body)
      Who.new(user, user_source, conversation, conversation_source, visit(env))
    end

    # A header as text a pattern can be matched against: a server may tag the bytes of one as UTF-8 that are not.
    def text(env, key) = Text.utf8(env[key].to_s)

    def parse(json)
      value = JSON.parse(json.to_s)
      value.is_a?(Hash) ? value : {}
    rescue JSON::ParserError, JSON::NestingError, EncodingError
      {}
    end

    def person(env, body)
      header = text(env, "HTTP_X_USER_ID")
      return [header, "header"] if id?(header)

      id = first_id(body["userId"], body["user_id"], (body["user"] if body["user"].is_a?(String)))
      return [id, "body"] if id

      subject = token_subject(text(env, "HTTP_AUTHORIZATION"))
      return [subject, "token"] if subject

      session(text(env, "HTTP_COOKIE"))
    end

    def session(cookie)
      found = SESSIONS.match(cookie.to_s)
      return [nil, nil] if found.nil? || found[2].length > 4096

      value = found[2]
      begin
        value = URI.decode_www_form_component(value)
      rescue ArgumentError
        # an undecodable value is kept as it came
      end
      subject = token_subject("Bearer #{value}")
      subject ? [subject, "token"] : ["#{found[1]}:#{value}", "session"]
    end

    def conversation(env, body)
      CONVERSATION_KEYS.each do |key|
        id = first_id(body[key])
        return [id, "request"] if id
      end
      if body["messages"].is_a?(Array) && (id = first_id(body["id"]))
        return [id, "request"]
      end

      query = query(text(env, "QUERY_STRING"))
      CONVERSATION_KEYS.each { |key| return [query[key], "request"] if id?(query[key]) }
      found = IN_PATH.match(text(env, "PATH_INFO"))
      found ? [found[1], "request"] : [nil, nil]
    end

    def visit(env)
      header = text(env, "HTTP_X_CORTAD_VISIT")
      return header if VISIT.match?(header)

      cookie = /(?:\A|;\s*)cortad_visit=([^;]*)/.match(text(env, "HTTP_COOKIE"))&.[](1)
      cookie if cookie && VISIT.match?(cookie)
    end

    def query(string)
      URI.decode_www_form(string.to_s).each_with_object({}) { |(key, value), all| all[key] ||= value }
    rescue ArgumentError
      {}
    end

    # The subject of a bearer JSON Web Token, read without verifying it: it names a person for grouping only.
    def token_subject(header)
      return unless header.is_a?(String) && header.length.between?(8, 8192) && BEARER.match?(header)

      parts = header[7..].strip.split(".", -1)
      return unless parts.length == 3

      claims = JSON.parse(decode64(parts[1]))
      return unless claims.is_a?(Hash)

      first_id(claims["sub"], claims["user_id"], claims["uid"], claims["id"])
    rescue JSON::ParserError, JSON::NestingError, EncodingError
      nil
    end

    def decode64(segment)
      segment.delete("=").tr("-_", "+/").unpack1("m")
    end

    def first_id(*values)
      values.each do |value|
        id = value.is_a?(Numeric) ? plain(value) : value
        return id if id?(id)
      end
      nil
    end

    # A number as every runtime writes it: the shortest digits that read back the same, no exponent
    # (Go's 'f', -1), so one person hashes alike everywhere. Nil for one JSON cannot hold.
    def plain(number)
      float = Float(number)
      return unless float.finite?

      mantissa, exponent = float.abs.to_s.split("e")
      whole, fraction = mantissa.split(".")
      digits = whole + fraction
      point = whole.length + exponent.to_i
      text = if point <= 0 then "0.#{'0' * -point}#{digits}"
             elsif point >= digits.length then digits + "0" * (point - digits.length)
             else "#{digits[0, point]}.#{digits[point..]}"
             end
      text = text.sub(/\.?0+\z/, "") if text.include?(".")
      float.negative? ? "-#{text}" : text
    end

    def id?(value) = value.is_a?(String) && !value.empty? && value.length <= MOST_ID
  end
end
