require "minitest/autorun"
require "rbconfig"
require_relative "../bench/bench"
require_relative "budget_test"

# How the budget test runs a bench side: to its end, or to a deadline that shows where the side was stuck.
class BenchTest < Minitest::Test
  STUCK = File.expand_path("../bench/stuck.rb", __dir__)

  # A slow runner's bench ran past the test watchdog's 240s with every side still working, and the watchdog
  # failed it as a hang.
  def test_the_budget_test_waits_for_every_side_to_reach_its_deadline
    every_side = Bench::PAIRS * 2 * Bench::SIDE_SECONDS + Bench::GDB_SECONDS + Bench::DUMP_SECONDS

    assert_operator BudgetTest.new("test_overhead_stays_within_budget").watchdog_seconds, :>, every_side
  end

  def test_a_side_past_its_deadline_says_where_it_stood
    probe = [RbConfig.ruby, "-r", STUCK, "-e", "puts 'started'; $stdout.flush; sleep"]
    error = assert_raises(RuntimeError) { Bench.side("probe side", probe, seconds: 1) }

    assert_match "probe side did not finish in 1s. It printed:\n", error.message
    assert_match(/^started$/, error.message)
    assert_match(/^TERM at the bench deadline; every Ruby thread:\n.*-e:1:in .*sleep/m, error.message)
    return unless RUBY_PLATFORM.include?("linux")

    assert_match(/^\d+ ruby: S \(sleeping\), in \S+/, error.message)
    assert_match(/^#0 |^No gdb on this machine/, error.message)
  end

  def test_a_command_past_its_deadline_is_killed
    stuck = nil
    Bench.finish([RbConfig.ruby, "-e", "sleep"], 1) { |waiter| stuck = waiter.pid }

    assert_raises(Errno::ESRCH) { Process.kill(0, stuck) }
  end

  def test_a_child_left_holding_the_output_does_not_hold_up_the_bench
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    out, status, stuck = Bench.finish([RbConfig.ruby, "-e", 'Process.spawn("sleep", "60"); puts "done"'], 30) { true }

    assert_nil stuck
    assert_predicate status, :success?
    assert_equal "done\n", out
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 10
  end
end
