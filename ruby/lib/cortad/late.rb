require_relative "clock"
require_relative "own"
require_relative "store"

module Cortad
  # The turns closed while a model call was still open, each sent at its deadline whatever the call has
  # done by then. One thread keeps them all: a hung provider under load closes a turn per request, and a
  # thread each would run out.
  module Late
    @lock = Mutex.new
    @waiting = ConditionVariable.new
    @due = []
    @thread = nil
    @pid = Process.pid

    class << self
      def after(seconds, turn)
        @lock.synchronize do
          restart if @pid != Process.pid
          at = Clock.mono + seconds
          @due.insert(@due.bsearch_index { |due, _| due > at } || @due.size, [at, turn])
          @thread = Thread.new { run } unless @thread&.alive?
          @waiting.signal
        end
      end

      def clear = @lock.synchronize { @due.clear }

      private

      # A forked child has no thread, and sends only what it closes itself.
      def restart
        @pid = Process.pid
        @due = []
        @thread = nil
      end

      def run
        Thread.current.report_on_exception = false
        Thread.current.name = "cortad-late"
        Fiber[Store::KEY] = nil
        Own.mark
        loop { next_due&.expire }
      rescue StandardError => e
        Cortad.warn_once(:late, "Deming's late sender stopped (#{e.message}); it starts again with the next late turn.")
      end

      # The turn whose deadline comes first, once it has.
      def next_due
        @lock.synchronize do
          if @due.empty? then @waiting.wait(@lock)
          elsif (left = @due.first[0] - Clock.mono).positive? then @waiting.wait(@lock, left)
          else return @due.shift[1]
          end
        end
        nil
      end
    end
  end
end
