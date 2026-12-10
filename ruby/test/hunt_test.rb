require "minitest/autorun"
require_relative "../bench/bench"

class HuntTest < Minitest::Test
  def test_sides_until_one_hangs
    skip unless ENV["CI"]

    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 480
    runs = 0
    while Process.clock_gettime(Process::CLOCK_MONOTONIC) < deadline
      Bench.run(runs.even? ? "with" : "bare")
      runs += 1
    end
    puts "#{runs} sides, none hung"
  end
end
