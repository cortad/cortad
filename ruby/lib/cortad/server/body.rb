require "stringio"
require_relative "../store"

module Cortad
  module Server
    # The response body the app returns, with every behaviour of the one it wraps: each, call for a
    # streaming body, to_ary, to_path and close. What the person receives is kept as it goes out, and the
    # turn ends when the server closes the body.
    class Body
      # The writable end a streaming body is given, which keeps what is written.
      class Stream
        TEXT = %i[print printf puts].freeze

        def initialize(stream, body)
          @stream = stream
          @body = body
        end

        def write(*chunks)
          chunks.each { @body.keep(_1) }
          @stream.write(*chunks)
        end

        def <<(chunk)
          @body.keep(chunk)
          @stream << chunk
          self
        end

        def respond_to_missing?(name, include_all = false) = @stream.respond_to?(name, include_all)

        # What the stream is told by print, printf and puts is kept as the text those write.
        def method_missing(name, *args, **options, &block)
          return super unless @stream.respond_to?(name)

          Cortad.guard(:server) { @body.keep(StringIO.new.tap { _1.public_send(name, *args) }.string) } if TEXT.include?(name)
          @stream.public_send(name, *args, **options, &block)
        end
      end

      def initialize(body, incoming)
        @body = body
        @incoming = incoming
        @turn = incoming.turn
      end

      def close
        Store.within(@turn) { @body.close } if @body.respond_to?(:close)
      ensure
        finish
      end

      def keep(chunk)
        return unless chunk.is_a?(String) && @turn.answering?

        Cortad.guard(:server) { @turn.deliver(chunk, @incoming.type) }
      end

      def respond_to_missing?(name, include_all = false) = @body.respond_to?(name, include_all)

      def method_missing(name, *args, **options, &block)
        return super unless @body.respond_to?(name)

        Store.within(@turn) do
          case name
          when :each then block ? written { each_kept(&block) } : to_enum(:each)
          when :call then written { @body.call(Stream.new(args.first, self)) }
          when :to_ary then @body.to_ary.each { keep(_1) }
          else @body.public_send(name, *args, **options, &block)
          end
        end
      end

      private

      def each_kept
        @body.each do |chunk|
          keep(chunk)
          yield chunk
        end
      end

      # A body closed before what it was writing came to its end was cut short.
      def written
        @writing = true
        result = yield
        @writing = false
        result
      end

      def finish
        return if @finished

        @finished = true
        @incoming.finish(aborted: @writing == true)
      end
    end
  end
end
