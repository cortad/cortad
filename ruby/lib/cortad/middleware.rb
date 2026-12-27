require_relative "server/body"
require_relative "server/incoming"
require_relative "store"
require_relative "turn"

module Cortad
  # A Rack middleware that opens a turn for each request the app serves, so the model calls made while
  # answering it are one turn with who asked, in which conversation and what they received. Rails gets it
  # first in its stack; any other Rack app gets it around the app Rack::Builder builds.
  class Middleware
    ENV_KEY = "cortad.turn"

    def initialize(app)
      @app = app
    end

    def call(env)
      incoming = open(env)
      return @app.call(env) unless incoming

      begin
        response = Store.within(incoming.turn) { @app.call(env) }
      rescue Exception => e # rubocop:disable Lint/RescueException
        Cortad.guard(:server) { incoming.failed(e) }
        incoming.finish
        raise
      end
      Cortad.guard(:server) { wrapped(response, incoming) } || response
    end

    private

    # The request's own turn, unless one is already open for it (an app wrapped twice) or Deming is off.
    def open(env)
      Cortad.guard(:server) do
        Server::Incoming.new(env).tap(&:tap_input) unless env[ENV_KEY] || !Cortad.watching?(:server) || !Cortad.on?
      end
    end

    def wrapped(response, incoming)
      status, headers, body = response
      incoming.answered(status, headers)
      return hijacked(response, incoming) if headers.respond_to?(:key?) && headers.key?("rack.hijack")

      [status, headers, Server::Body.new(body, incoming)]
    end

    # A hijacked response is written by the app on the socket, past the body: its turn ends here.
    def hijacked(response, incoming)
      incoming.finish
      response
    end
  end
end
