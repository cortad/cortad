require_relative "../infer"
require_relative "input"

module Cortad
  module Server
    # One request the app is serving: what it carried when it arrived, and how it was answered.
    class Incoming
      attr_reader :turn

      def initialize(env)
        @env = env
        @turn = Turn.new
        @status = 200
        @failure = nil
        env[Middleware::ENV_KEY] = @turn
        ObjectSpace.define_finalizer(self, Incoming.forget(@turn.holder))
      end

      # A request the server drops without closing its body never ends its turn, and a thread it started
      # would keep the turn through fiber storage: once the request is collected, the holder is emptied.
      # Built here so the proc holds only the holder, never the request or the turn.
      def self.forget(holder) = proc { holder.turn = nil }

      # The JSON body the app reads is kept as it reads it, for the ids it may carry.
      def tap_input
        input = @env["rack.input"]
        return unless input && @env["CONTENT_TYPE"].to_s.include?("json") && @env["CONTENT_LENGTH"].to_i <= Turn::MOST_BODY

        @env["rack.input"] = Input.new(input, @turn)
      end

      def answered(status, headers)
        @status = status.to_i
        @headers = headers
      end

      def failed(error)
        @status = 500
        @failure = { name: error.class.name.to_s, message: error.message.to_s[0, 500] }
      end

      # The content type of what the app writes, read when the first byte is kept.
      def type
        @type ||= (@headers && (@headers["content-type"] || @headers["Content-Type"])).to_s
      end

      # Ends the turn: filled from the request and its answer when it called a model, else let go. aborted
      # says the response was not written to its end.
      def finish(aborted: false)
        @aborted = aborted
        Cortad.guard(:server) { settle }
        Cortad.guard(:server) { @turn.close }
      end

      private

      def settle
        return unless @turn.calls?

        @turn.status = @status
        @turn.failure = @failure
        @turn.aborted = @aborted
        @turn.infer(Infer.request(@env, @turn.take_body))
      end
    end
  end
end
