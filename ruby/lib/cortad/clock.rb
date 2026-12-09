module Cortad
  module Clock
    module_function

    def ms = Process.clock_gettime(Process::CLOCK_REALTIME, :millisecond)

    def mono = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  end
end
