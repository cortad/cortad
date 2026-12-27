require "net/http"
require_relative "watch"

module Cortad
  # Net::HTTP is what every Ruby HTTP client the AI SDKs use sits on: Faraday's default adapter, the
  # official OpenAI and Anthropic gems. Both modules are prepended, so the app's requests go through its
  # own Net::HTTP exactly once, as they were given, and their responses are the server's, byte for byte.
  module Outbound
    # Added to Net::HTTP.
    module Request
      def request(req, body = nil, &block)
        watch = started? && Watch.open(self, req, body)
        return super unless watch

        response = nil
        begin
          response = super(req, body) do |res|
            Cortad.guard(:outbound) { watch.response(res) }
            yield res if block
          end
        rescue Exception => e # rubocop:disable Lint/RescueException
          Cortad.guard(:outbound) { watch.failed(e) }
          raise
        ensure
          Cortad.guard(:outbound) { watch.done(response) }
        end
        response
      end
    end

    # Added to Net::HTTPResponse: a body is kept as the app reads it, whole or in the pieces a block is given.
    module Response
      def read_body(dest = nil, &block)
        call = @cortad_call
        return super unless call&.start_reading(streamed: !block.nil?)

        finished = false
        begin
          body =
            if block
              super(dest) do |chunk|
                Cortad.guard(:outbound) { call.got(chunk) }
                yield chunk
              end
            else
              before = dest.is_a?(String) ? dest.bytesize : 0
              super.tap { |all| Cortad.guard(:outbound) { call.got(all.byteslice(before..)) } if all.is_a?(String) }
            end
          finished = true
          body
        rescue Exception => e # rubocop:disable Lint/RescueException
          Cortad.guard(:outbound) { call.read_failed(e) }
          raise
        ensure
          Cortad.guard(:outbound) { call.finish(self, finished) }
        end
      end
    end

    def self.install
      Net::HTTP.prepend(Request)
      Net::HTTPResponse.prepend(Response)
    end
  end
end
