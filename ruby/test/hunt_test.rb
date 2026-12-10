require "minitest/autorun"
require_relative "../bench/bench"

class HuntTest < Minitest::Test
  5.times do |round|
    define_method("test_sides_until_one_hangs_#{round}") do
      skip unless ENV["CI"]

      deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 100
      runs = 0
      while Process.clock_gettime(Process::CLOCK_MONOTONIC) < deadline
        Bench.run(runs.even? ? "with" : "bare", round)
        runs += 1
      end
      puts "round #{round}: #{runs} sides, none hung"
    end
  end
end
