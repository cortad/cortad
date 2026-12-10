require "json"
require "uri"
require_relative "text"

module Cortad
  # Who is talking and in which conversation, read when the request ends from what it already carries,
  # as the npm package reads it (js/infer.mjs). The person is the user the app's own sign-in already
  # loaded (Warden's, so Devise's), or the header the app's own gateway sets where CORTAD_USER_HEADER
  # names it: nothing else a client sends names anyone. The body was kept only for the conversation and
  # is never sent.
  module Infer
    MOST_ID = 200
    CONVERSATION_KEYS = %w[conversationId conversation_id sessionId session_id chatId chat_id threadId thread_id
                           convoId convo_id].freeze
    IN_PATH = %r{/(?:chats?|conversations?|threads?|sessions?|convos?)/([A-Za-z0-9_-]{8,128})(?:/|\z)}
    VISIT = /\A[0-9a-f-]{8,64}\z/
    VISIT_LANGUAGE = /(?:\A|,)[ \t]*x-cortad-([0-9a-f]{8})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{4})([0-9a-f]{4})-([0-9a-f]{8})[ \t]*(?:,|\z)/
    SAME_SITE = %w[same-origin same-site].freeze

    Who = Struct.new(:user, :user_source, :conversation, :conversation_source, :visit)

    module_function

    # env is the Rack environment; json the bytes of its JSON body, if any were read; header the Rack key
    # of the header CORTAD_USER_HEADER names.
    def request(env, json, header = Cortad.wire&.user_header)
      body = parse(json)
      user, user_source = person(env, header)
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

    def person(env, header)
      user = signed_in(env["warden"])
      return [user, "request"] if user

      given = once(env, header) if header
      id?(given) ? [given, "header"] : [nil, nil]
    end

    # A header's value where it arrived once. The server joins a repeated header with commas before Rack
    # sees it, and a gateway that appends leaves the client's copy in the join, so one with a comma names
    # no one.
    def once(env, key)
      value = text(env, key)
      value unless value.include?(",")
    end

    # The user Warden (and so Devise) already loaded for this request, read from what it holds: one it never
    # loaded is never fetched here, which would cost a session read.
    def signed_in(warden)
      users = warden.instance_variable_get(:@users) if warden.respond_to?(:authenticated?)
      user = users[warden.config.default_scope] if users.is_a?(Hash)
      first_id(user.id) if user.respond_to?(:id)
    rescue StandardError
      nil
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

    # The page tag's visit: its header on the page's own server; on the app's other hosts a
    # Content-Language entry x-cortad- and its 32 hex digits in four groups of 8, a valid BCP 47 tag CORS
    # lets through unasked; or its cookie, up to the first dot, where the app sends credentials. Any site's
    # page can send that Content-Language unasked too, so it counts only on a request the browser marks as
    # from the app's own site, which page script cannot fake.
    def visit(env)
      header = text(env, "HTTP_X_CORTAD_VISIT")
      return header if VISIT.match?(header)

      m = SAME_SITE.include?(text(env, "HTTP_SEC_FETCH_SITE")) && VISIT_LANGUAGE.match(text(env, "HTTP_CONTENT_LANGUAGE"))
      return "#{m[1]}-#{m[2]}-#{m[3]}-#{m[4]}-#{m[5]}#{m[6]}" if m

      cookie = /(?:\A|;\s*)cortad_visit=([^;.]*)/.match(text(env, "HTTP_COOKIE"))&.[](1)
      cookie if cookie && VISIT.match?(cookie)
    end

    def query(string)
      URI.decode_www_form(string.to_s).each_with_object({}) { |(key, value), all| all[key] ||= value }
    rescue ArgumentError
      {}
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
