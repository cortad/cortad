require_relative "match"
require_relative "own"
require_relative "store"
require_relative "text"
require_relative "turn"

module Cortad
  # What the request body stream a client was given says as it is read, kept for the call.
  class SentTap
    def initialize(io, call)
      @io = io
      @call = call
    end

    def read(*args)
      keep(@io.read(*args))
    end

    def respond_to_missing?(name, include_all = false) = @io.respond_to?(name, include_all)

    def method_missing(name, *args, &block)
      return super unless @io.respond_to?(name)

      out = @io.public_send(name, *args, &block)
      name == :readpartial ? keep(out) : out
    end

    private

    def keep(bytes)
      Cortad.guard(:outbound) { @call.keep_sent(bytes) } if bytes.is_a?(String)
      bytes
    end
  end

  # One request in flight through Net::HTTP: a model call kept with its bytes, or another request kept
  # as a step of the turn that is open.
  class Watch
    # The request's watch, or nil when nothing of it is to be kept. Most requests are neither a model call
    # nor part of a turn, and are let go before anything is built for them.
    def self.open(http, req, body)
      post = req.method == "POST"
      return unless post || Fiber[Store::KEY]

      Cortad.guard(:outbound) do
        build(http, req, body, post) unless Own.mine? || !Cortad.watching?(:outbound) || !Cortad.on?
      end
    end

    def self.build(http, req, body, post)
      path = req.path.to_s
      path = path[0, path.index("?")] if path.include?("?")
      model = post && Match.model?(path, http.address)
      turn = Store.current || (Turn.new(closed: true) if model)
      return unless turn

      host = authority(http)
      call = Call.new(turn, Text.utf8(host), Text.utf8(path)) if model
      return if call && !turn.begin_call(call)

      new(turn, call, req, host, path).tap { _1.keep_sent(body) if call }
    end

    def self.authority(http)
      host = http.address.include?(":") ? "[#{http.address}]" : http.address
      http.port == (http.use_ssl? ? 443 : 80) ? host : "#{host}:#{http.port}"
    end

    def initialize(turn, call, req, host, path)
      @turn = turn
      @call = call
      @req = req
      @host = host
      @path = path
      @start = Clock.ms
    end

    # The response, once its head has arrived: its body is kept as the app reads it.
    def response(response)
      return unless @call

      @call.answered(response)
      response.instance_variable_set(:@cortad_call, @call)
    end

    def failed(error)
      @call.request_failed(error) if @call && @call.status.zero?
    end

    def done(response)
      @req.body_stream = @stream if @stream
      return @turn.add_step(step(response)) unless @call

      @call.finish(response, false)
    end

    def keep_sent(body)
      sent = body.is_a?(String) ? body : @req.body
      if sent.is_a?(String)
        @call.keep_sent(sent.byteslice(0, Call::MOST))
      elsif (@stream = @req.body_stream)
        @req.body_stream = SentTap.new(@stream, @call)
      end
    end

    private

    def step(response)
      { kind: "http", method: @req.method, host: @host, path: @path, status: response ? response.code.to_i : 0,
        start: @start, end: Clock.ms }
    end
  end
end
