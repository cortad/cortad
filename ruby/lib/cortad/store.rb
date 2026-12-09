module Cortad
  # The turn of the code that is running: kept in fiber storage, so the threads and fibers a request
  # starts see it as well.
  module Store
    KEY = :cortad_turn

    module_function

    def current
      turn = Fiber[KEY]
      turn if turn&.live?
    end

    # Runs the block as part of turn, and puts back whatever turn the caller was in.
    def within(turn)
      before = Fiber[KEY]
      Fiber[KEY] = turn
      yield
    ensure
      Fiber[KEY] = before
    end
  end
end
