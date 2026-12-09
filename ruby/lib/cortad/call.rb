require "json"
require_relative "buffer"
require_relative "clock"

module Cortad
  # A model call as it crossed the network: the bytes the app sent and the bytes it read.
  class Call
    MOST = 4 << 20
    ENDS = ["[DONE]", "message_stop", "response.completed", "response.incomplete", "response.failed",
            '"finishReason"', '"finish_reason":"', '"done":true', "stream-end", "message-end"].freeze

    attr_reader :host, :path, :start, :first, :end, :status, :type, :encoding, :failure

    def initialize(turn, host, path)
      @turn = turn
      @host = host
      @path = path
      @start = Clock.ms
      @first = @end = @status = 0
      @type = @encoding = ""
      @sent = Buffer.new
      @got = Buffer.new
      @reading = @done = @taken = false
    end

    def keep_sent(bytes)
      @turn.sync { @sent.add(bytes, MOST) unless @taken }
    end

    def answered(response)
      @status = response.code.to_i
      @type = response["content-type"].to_s
    end

    # True for the first read of the body only: a second read returns what the first kept. A body read
    # whole has arrived by the time it is asked for; a streamed one has its first byte when it comes.
    def start_reading(streamed:)
      @turn.sync do
        return false if @reading

        @first = Clock.ms unless streamed
        @reading = true
      end
    end

    def got(chunk)
      @turn.sync do
        @first = Clock.ms if @first.zero? && !chunk.empty?
        @got.add(chunk, MOST) unless @taken
      end
    end

    def read_failed(error)
      fail_with("AbortError", error)
    end

    def request_failed(error)
      fail_with("Error", error)
    end

    # Ends the call. finished says the body was read to its end; one closed before it was cut short
    # only when what came holds no end of its own.
    def finish(response, finished)
      @turn.sync do
        return if @done

        @done = true
        @end = Clock.ms
        @encoding = response["content-encoding"].to_s if response
        if !finished && @failure.nil? && response && @status < 400 && !complete?
          @failure = { name: "AbortError", message: "the response was closed before its end" }
        end
      end
      @turn.call_ended
    end

    # Gives back the bytes this call held, unsent, and keeps it from holding more.
    def release
      @turn.sync do
        @taken = true
        @sent.take
        @got.take
      end
    end

    # Takes the bytes for sending.
    def take
      @turn.sync do
        @taken = true
        [@sent.take, @got.take]
      end
    end

    private

    def fail_with(name, error)
      @turn.sync { @failure ||= { name: name, message: error.message.to_s[0, 500] } }
    end

    def complete?
      return true if @type.include?("json") && !@type.include?("ndjson") && valid_json?(@got.to_s)

      tail = @got.to_s.byteslice([@got.size - 2048, 0].max, 2048)
      ENDS.any? { tail.include?(_1) }
    end

    def valid_json?(bytes)
      JSON.parse(bytes)
      true
    rescue JSON::ParserError, JSON::NestingError, EncodingError
      false
    end
  end
end
