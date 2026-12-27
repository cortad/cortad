module Cortad
  # The thread that sends turns: its own requests are never watched.
  module Own
    KEY = :cortad_own

    module_function

    def mark = Thread.current.thread_variable_set(KEY, true)

    def mine? = Thread.current.thread_variable_get(KEY)
  end
end
