require "securerandom"
require "set"
require_relative "buffer"
require_relative "call"
require_relative "clock"
require_relative "health"
require_relative "late"

module Cortad
  # One request the app served, or one model call made outside any.
  class Turn
    MOST_CALLS = 64
    MOST_STEPS = 200
    MOST_DELIVERED = 128 << 10
    MOST_BODY = 256 << 10
    LATE = 30
    # A request that stays open (a websocket, a long poll) has served one turn once its model calls have
    # been quiet this long; the next call begins another.
    QUIET = 10
    # What the person received is kept for text, JSON and event streams; a file or an image is not text.
    READABLE = %r{\A\z|text|json|event-stream}i

    attr_reader :calls, :steps, :start, :end, :delivered_type
    attr_accessor :status, :failure, :aborted
    attr_reader :user, :user_source, :conversation, :conversation_source, :visit

    # closed: true is a model call made outside any request, a turn of its own that goes when its call ends.
    def initialize(closed: false)
      @lock = Mutex.new
      @start = Clock.ms
      @end = @status = 0
      @calls = []
      @steps = []
      @pending = 0
      @last = 0.0
      @closed = closed
      @queued = @answering = false
    end

    def sync(&) = @lock.synchronize(&)

    def id = @id ||= SecureRandom.uuid

    def identify(user)
      sync { @user, @user_source = user, "app" }
    end

    def name_conversation(id)
      sync { @conversation, @conversation_source = id, "app" }
    end

    # Words masked wherever they stand in this turn (Cortad.hide). Once the turn is queued they are read
    # for its encoding, and none is added after: nil then, else whether every phrase fit.
    def hide(phrases)
      sync { Health.hide(@hidden ||= Set.new, phrases) unless @queued }
    end

    def hidden = sync { @hidden&.dup }

    # What the request itself showed, where the app has not said: filled in once, when it ends.
    def infer(who)
      sync do
        @user, @user_source = who.user, who.user_source if @user.nil? && who.user
        @conversation, @conversation_source = who.conversation, who.conversation_source if @conversation.nil? && who.conversation
        @visit = who.visit
      end
    end

    def begin_call(call)
      sync do
        return false if @queued || @calls.size >= MOST_CALLS

        @calls << call
        @pending += 1
        @answering = true
      end
    end

    def call_ended
      ready = sync do
        @pending -= 1
        @last = Clock.mono
        ready_locked?
      end
      enqueue if ready
    end

    def add_step(step)
      sync { @steps << step if !@queued && @steps.size < MOST_STEPS }
    end

    # What the app wrote to the person once the turn's first model call began.
    def deliver(chunk, type)
      return unless @answering && READABLE.match?(type)

      sync do
        unless @queued
          @delivered_type ||= type
          (@delivered ||= Buffer.new).add(chunk, MOST_DELIVERED)
        end
      end
    end

    def keep_body(chunk)
      sync { (@body ||= Buffer.new).add(chunk, MOST_BODY) unless @queued }
    end

    def take_body = sync { @body ? @body.take : Buffer::EMPTY }

    def take_delivered = sync { @delivered ? @delivered.take : Buffer::EMPTY }

    def answering? = @answering

    def calls? = !@calls.empty?

    # Ends the turn. It goes once its calls have, or LATE seconds after, and a turn that called no model
    # is let go.
    def close
      ready = late = false
      sync do
        return if @closed

        @closed = true
        @end = Clock.ms
        if @calls.empty?
          @queued = true
          @holder&.turn = nil
          @delivered&.take
          @body&.take
          return
        end
        ready = ready_locked?
        late = !ready && @pending.positive?
      end
      if ready
        enqueue
      elsif late
        send_late
      end
    end

    # What fiber storage holds in place of the turn: a holder the turn empties once it is queued or let go,
    # so a thread that outlives the request keeps an empty holder, never the turn. Not a WeakRef: Ruby
    # 3.3's collector can crash marking a WeakMap entry (rb_gc_mark_weak).
    Holder = Struct.new(:turn)

    def holder = @holder ||= Holder.new(self)

    # Whether a model call can still join this turn: not sent, not full, not gone quiet. Read without the
    # lock: a call that races the turn's end is let in or out by begin_call, which does hold it.
    def live?
      !(@queued || @calls.size >= MOST_CALLS || (@pending.zero? && !@calls.empty? && Clock.mono - @last > QUIET))
    end

    # The deadline of a turn closed while a call was open: it goes now, with what it has, unless it already has.
    def expire
      send = sync { !@queued && (@queued = true) }
      enqueue if send
    end

    # Gives back every byte the turn held, unsent.
    def release
      @holder&.turn = nil
      sync do
        @delivered&.take
        @body&.take
      end
      @calls.each(&:release)
    end

    private

    def ready_locked?
      return false if !@closed || @pending.positive? || @queued

      @end = Clock.ms if @end.zero?
      @queued = true
    end

    def enqueue
      @holder&.turn = nil
      wire = Cortad.wire
      wire ? wire.push(self) : release
    end

    def send_late = Late.after(LATE, self)
  end
end
