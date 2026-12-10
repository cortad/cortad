require "minitest/autorun"
require "rbconfig"
require_relative "../bench/bench"

# How the budget test runs a bench side: to its end, or to a deadline that shows where the side was stuck.
class BenchTest < Minitest::Test
  TRACED = File.expand_path("../bench/traced.rb", __dir__)

  def test_a_side_past_its_deadline_is_shown_then_killed
    stuck = nil
    error = assert_raises(RuntimeError) do
      Bench.finish([RbConfig.ruby, "-e", "puts 'started'; $stdout.flush; sleep"], 1) do |pid, printed|
        stuck = pid
        raise "stuck after #{printed.inspect}"
      end
    end

    assert_equal 'stuck after "started\n"', error.message
    assert_raises(Errno::ESRCH) { Process.kill(0, stuck) }
  end

  def test_a_side_that_left_a_child_holding_its_output_still_finishes
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    out, status = Bench.finish([RbConfig.ruby, "-e", 'Process.spawn("sleep", "60"); puts "done"'], 30) { flunk "timed out" }

    assert status.success?
    assert_equal "done\n", out
    assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 10
  end

  def test_a_stuck_side_shows_each_thread_and_its_native_stack
    skip "reads /proc" unless RUBY_PLATFORM.include?("linux")

    report = nil
    Bench.finish([RbConfig.ruby, "-r", TRACED, "-e", "sleep"], 1) { |pid, _| report = Bench.threads_of(pid) }

    assert_match(/^\d+ ruby: S \(sleeping\), in \S+/, report)
    assert_match(/^#0 |^No gdb on this machine/, report)
  end
end
