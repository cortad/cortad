require "weakref"

module Cortad
  # The turn of the code that is running: kept in fiber storage, so the threads and fibers a request
  # starts see it as well. Storage is copied into every thread started inside a request, and a thread
  # that outlives it (the one Ruby 3.3's Timeout starts at its first use) would hold the turn and its
  # bytes for good, so the storage holds the turn weakly.
  module Store
    KEY = :cortad_turn

    module_function

    def current
      turn = begin
        Fiber[KEY]&.__getobj__
      rescue WeakRef::RefError
        nil
      end
      turn if turn&.live?
    end

    # Runs the block as part of turn, and puts back whatever turn the caller was in.
    def within(turn)
      before = Fiber[KEY]
      Fiber[KEY] = turn&.weak
      yield
    ensure
      Fiber[KEY] = before
    end
  end
end
