package cortad

import (
	"os"
	"testing"
)

// TestOverheadBudgets holds Cortad's cost on the app's path to its budget, measured against the same
// work done bare, so a slower machine moves both sides. Runs when CORTAD_BUDGETS is set (CI sets it
// through the go job) or with -run TestOverheadBudgets.
func TestOverheadBudgets(t *testing.T) {
	if testing.Short() || raceDetector {
		t.Skip("budgets are measured without the race detector, which slows every path")
	}
	if os.Getenv("CI") == "" && !testing.Verbose() && os.Getenv("CORTAD_BUDGETS") == "" {
		t.Skip("set CORTAD_BUDGETS=1 to measure")
	}
	cases := []struct {
		name       string
		with, bare func(*testing.B)
		budgetNs   float64
	}{
		{"incoming request without a model call", BenchmarkRequestWithoutModel, BenchmarkRequestWithoutModelBare, 600},
		{"outbound request outside a turn", BenchmarkOutboundOutsideTurn, BenchmarkOutboundBare, 100},
		{"outbound request kept as a step", BenchmarkOutboundStepInTurn, BenchmarkOutboundBare, 400},
		{"model call on the app's path", BenchmarkModelCall, BenchmarkModelCallBare, 5000},
	}
	for _, c := range cases {
		with := testing.Benchmark(c.with)
		bare := testing.Benchmark(c.bare)
		added := float64(with.NsPerOp()) - float64(bare.NsPerOp())
		t.Logf("%s: %.0f ns added (%d with, %d bare)", c.name, added, with.NsPerOp(), bare.NsPerOp())
		if added > c.budgetNs {
			t.Errorf("%s adds %.0f ns, over its %.0f ns budget", c.name, added, c.budgetNs)
		}
	}
}
