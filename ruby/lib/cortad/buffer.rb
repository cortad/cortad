module Cortad
  # Every kept byte counts against one budget for the process, whatever turn holds it.
  module Held
    MOST = 64 << 20

    @lock = Mutex.new
    @bytes = 0
    @pid = Process.pid

    # Bytes of buffers that were garbage collected unsent: a finalizer cannot take a lock the thread it
    # interrupts may hold, so it leaves the count here and the next take or read gives it back.
    @lapsed = Thread::Queue.new

    class << self
      attr_reader :lapsed

      def bytes = @lock.synchronize { settle; @bytes }

      def take(count)
        @lock.synchronize do
          forked
          settle
          return false if @bytes + count > MOST

          @bytes += count
          true
        end
      end

      def give(count)
        @lock.synchronize { @bytes = [@bytes - count, 0].max }
      end

      private

      def settle
        @bytes = [@bytes - @lapsed.pop(true), 0].max until @lapsed.empty?
      end

      # A forked child holds none of what its parent's requests were keeping.
      def forked
        return if @pid == Process.pid

        @pid = Process.pid
        @bytes = 0
      end
    end
  end

  # Bytes kept up to a limit of their own and of the process; what does not fit is left out.
  class Buffer
    EMPTY = String.new(encoding: Encoding::BINARY).freeze

    # What a buffer that is collected still holding bytes gives back; it must not hold the buffer.
    def self.lapse(held) = proc { Held.lapsed << held[0] if held[0].positive? }

    def initialize
      @bytes = EMPTY
      @held = nil
    end

    def add(chunk, most)
      return if chunk.nil? || chunk.empty?

      room = most - @bytes.bytesize
      return if room <= 0

      chunk = chunk.byteslice(0, room) if chunk.bytesize > room
      return unless Held.take(chunk.bytesize)

      ObjectSpace.define_finalizer(self, Buffer.lapse(@held = [0])) unless @held
      @held[0] += chunk.bytesize

      @bytes = String.new(encoding: Encoding::BINARY) if @bytes.frozen?
      @bytes << chunk.b
    end

    def size = @bytes.bytesize

    def to_s = @bytes

    # Hands the bytes over and gives their room back.
    def take
      out = @bytes
      Held.give(out.bytesize) unless out.empty?
      @held[0] = 0 if @held
      @bytes = EMPTY
      out
    end
  end
end
