module Cortad
  module Server
    # The request body the app reads, kept as it reads it (JSON only, up to 256 KiB) so the person and
    # the conversation can be read from it when the request ends. Never sent.
    #
    # It offers exactly what the input it wraps offers: Rack 3 inputs cannot rewind, and an app that asks
    # must be told so.
    class Input
      READS = %i[read gets readpartial read_nonblock].freeze

      def initialize(input, turn)
        @input = input
        @turn = turn
        @kept = false
        @sealed = false
      end

      def respond_to_missing?(name, include_all = false) = @input.respond_to?(name, include_all)

      def method_missing(name, *args, **options, &block)
        return super unless @input.respond_to?(name)

        case name
        when *READS then keep(@input.public_send(name, *args, **options))
        when :each then block ? each_kept(&block) : to_enum(:each)
        when :rewind then rewind
        else @input.public_send(name, *args, **options, &block)
        end
      end

      private

      def each_kept
        @input.each do |line|
          keep(line)
          yield line
        end
      end

      # A body read again from the start is not kept twice.
      def rewind
        @sealed = @kept
        @input.rewind
      end

      def keep(bytes)
        return bytes unless bytes.is_a?(String) && !@sealed

        @kept = true
        Cortad.guard(:server) { @turn.keep_body(bytes) }
        bytes
      end
    end
  end
end
