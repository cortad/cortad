require "json"
require "monitor"
require "uri"
require "zlib"
require_relative "clock"
require_relative "delivery"
require_relative "encode"
require_relative "own"
require_relative "store"
require_relative "version"

module Cortad
  # The way out of the app: finished turns wait in a bounded queue and a thread of Cortad's own masks,
  # encodes, gzips, signs and posts them in batches. No request waits for it, and a refusal or an
  # outage costs the app nothing but the turns dropped.
  class Wire
    BATCH_TURNS = 50
    BATCH_BYTES = 8 << 20
    MOST_QUEUED = 10_000
    MOST_PAYLOAD = 16 << 20
    ATTEMPTS = 5

    class << self
      # How long a finished turn waits for others to go with it, in seconds.
      attr_accessor :idle
    end
    self.idle = 1.0

    attr_reader :release, :user_header, :health

    def initialize(endpoint, key, release, user_header = nil, health = false)
      @endpoint = URI(endpoint)
      @key = key
      @release = release
      @user_header = user_header
      @health = health
      @forking = Mutex.new
      @dropped = 0
      @retired = false
      start_over
    end

    def push(turn)
      fork_check
      return turn.release if @retired

      @lock.synchronize do
        @queue.push(turn)
        shed
        spawn_sender
      end
    end

    # Sends every finished turn now and returns once they have gone or timeout seconds have passed.
    # A server never needs it; a program that exits straight after its last turn calls it first.
    def flush(timeout = 5)
      fork_check
      deadline = Clock.mono + timeout
      @lock.synchronize do
        return true if idle?

        @hurry = true
        spawn_sender
        @pause.broadcast
      end
      until idle?
        return false if Clock.mono >= deadline

        sleep 0.005
      end
      true
    end

    private

    # Nothing waits when the sender is blocked on an empty queue, or there is no sender and no turn.
    def idle?
      @queue.empty? && @carry.empty? && @spill.nil? && @ahead.nil? &&
        (@thread.nil? || !@thread.alive? || @queue.num_waiting.positive?)
    end

    # A child of a fork starts with no thread and none of the turns its parent was holding, which the
    # parent still sends.
    def fork_check
      return if @pid == Process.pid

      @forking.synchronize { start_over unless @pid == Process.pid }
    end

    def start_over
      @pid = Process.pid
      @lock = Monitor.new
      @pause = @lock.new_cond
      @queue = Thread::Queue.new
      @carry = []
      @spill = @ahead = @thread = nil
      @hurry = false
      @failures = @backoff = 0
    end

    def spawn_sender
      return if @thread&.alive?

      @thread = Thread.new { run }
    end

    # Past MOST_QUEUED the oldest turns are let go and counted.
    def shed
      while @queue.size + @carry.size + (@ahead ? 1 : 0) > MOST_QUEUED
        oldest = pop_now or break
        oldest.release
        @dropped += 1
      end
    end

    def pop_now
      @queue.pop(true)
    rescue ThreadError
      nil
    end

    def run
      Thread.current.report_on_exception = false
      Thread.current.name = "cortad"
      Fiber[Store::KEY] = nil
      Own.mark
      loop do
        @ahead = @queue.pop if @carry.empty? && @spill.nil? && @ahead.nil?
        pause
        drain
      end
    rescue StandardError => e
      Cortad.warn_once(:sender, "Deming's sender stopped (#{e.message}); it starts again with the next turn.")
    end

    # The quiet that lets turns go together, or the backoff after a failure; a flush ends the first only.
    def pause
      deadline = Clock.mono + (@backoff.positive? ? @backoff : Wire.idle)
      @lock.synchronize do
        until (left = deadline - Clock.mono) <= 0 || (@hurry && @backoff.zero?)
          @pause.wait(left)
        end
      end
    end

    def drain
      loop do
        return discard_all if @retired

        fill_batch
        return @lock.synchronize { @hurry = false } if @carry.empty?

        case send_batch
        when :sent then forget_batch(false)
        when :retry
          @failures += 1
          return @backoff = 2**(@failures - 1) if @failures < ATTEMPTS

          forget_batch(true)
        else forget_batch(true)
        end
      end
    end

    # Up to BATCH_TURNS turns, encoded once, here, off every request, within BATCH_BYTES.
    def fill_batch
      return unless @carry.empty?

      size = 0
      while @carry.size < BATCH_TURNS && (json = @spill || next_json)
        @spill = nil
        if size + json.bytesize > BATCH_BYTES && !@carry.empty?
          @spill = json
          break
        end
        @carry << json
        size += json.bytesize
      end
    end

    def next_json
      loop do
        turn = @ahead || pop_now or return
        @ahead = nil
        json = encoded(turn) and return json
      end
    end

    # Nil for a turn none of whose calls was a model call: it goes nowhere.
    def encoded(turn)
      raw = Encode.raw(turn, @key, @health)
      JSON.generate(raw) unless raw[:calls].empty?
    rescue StandardError, SystemStackError
      turn.release
      @lock.synchronize { @dropped += 1 }
      nil
    end

    def forget_batch(dropped)
      @lock.synchronize { @dropped += @carry.size } if dropped
      @carry.clear
      @failures = @backoff = 0
    end

    def discard_all
      @carry.clear
      @spill = nil
      [@ahead, *Array.new(@queue.size) { pop_now }].compact.each(&:release)
      @ahead = nil
    end

    def send_batch
      dropped = @lock.synchronize { @dropped }
      payload = %({"sdk":"cortad-ruby/#{VERSION}","release":#{JSON.generate(@release)},"dropped":#{dropped},) +
                %("turns":[],"signals":[],"raw":[#{@carry.join(",")}]})
      return :drop if payload.bytesize > MOST_PAYLOAD

      outcome = outcome_of(Delivery.post(@endpoint, @key, Zlib.gzip(payload)))
      @lock.synchronize { @dropped -= dropped } if outcome == :sent
      outcome
    rescue StandardError
      :retry
    end

    def outcome_of(code)
      case code
      when 200..299 then :sent
      when 401, 403
        @retired = true
        Cortad.refuse("the API key was refused, so Deming is off until the app restarts with a valid CORTAD_API_KEY.")
        :drop
      when 429, 500.. then :retry
      else :drop
      end
    end
  end
end
