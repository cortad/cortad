require "minitest/autorun"
require_relative "../bench/bench"

# Holds Cortad's cost on the app's path to its budget, measured against the same work done without Cortad
# loaded, so a slower machine moves both sides. Runs when CORTAD_BUDGETS is set (CI sets it through the
# ruby job) or through rake budget.
class BudgetTest < Minitest::Test
  # Nanoseconds added to one operation, about four times what the reference machine measures. A slower machine,
  # such as a CI runner, scales them by how much slower it does the bare outbound request, as the other
  # runtimes do; REFERENCE_BARE_NS is that request on the reference machine.
  BUDGETS = { "request" => 6_000, "outbound" => 2_500, "step" => 8_000, "model" => 48_000, "turn" => 190_000 }.freeze
  REFERENCE_BARE_NS = 13_800.0

  def test_overhead_stays_within_budget
    skip "set CORTAD_BUDGETS=1 to measure" unless ENV["CORTAD_BUDGETS"] || ENV["CI"]

    added = Bench.added
    scale = [added.fetch("outbound")[:bare] / REFERENCE_BARE_NS, 1.0].max
    puts format("Budgets scaled by %.2f on this machine.", scale)
    added.each do |path, figures|
      budget = BUDGETS.fetch(path) * scale
      puts format("%s: %.0f ns added (%.0f with, %.0f bare)", Bench::PATHS.fetch(path), figures[:added], figures[:with], figures[:bare])
      assert_operator figures[:added], :<=, budget, "#{Bench::PATHS[path]} adds #{figures[:added].round} ns, over its #{budget.round} ns budget"
    end
  end
end
