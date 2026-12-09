package cortad

import (
	"os"
	"testing"
)

// TestOverheadBudgets holds Cortad's cost on the app's path to its budget, measured against the same
// work done bare. A budget is set on the machine the README measures (an Apple M4 Pro); a slower
// machine, such as a CI runner, scales each budget by how much slower it does the bare work, as the
// npm package's benchmarks do. Each side is the best of three runs, taken in turn, so a noisy runner
// is not read as a slow Cortad. Runs in CI, with -v, or with CORTAD_BUDGETS set.
func TestOverheadBudgets(t *testing.T) {
	if testing.Short() || raceDetector {
		t.Skip("budgets are measured without the race detector, which slows every path")
	}
	if os.Getenv("CI") == "" && !testing.Verbose() && os.Getenv("CORTAD_BUDGETS") == "" {
		t.Skip("set CORTAD_BUDGETS=1 to measure")
	}
	// BenchmarkOutboundBare on the machine the budgets were set on.
	const referenceBareNs = 260.0
	cases := []struct {
		name       string
		with, bare func(*testing.B)
		budgetNs   float64
	}{
		{"incoming request without a model call", BenchmarkRequestWithoutModel, BenchmarkRequestWithoutModelBare, 600},
		{"outbound request outside a turn", BenchmarkOutboundOutsideTurn, BenchmarkOutboundBare, 100},
		{"outbound request kept as a step", BenchmarkOutboundStepInTurn, BenchmarkOutboundBare, 400},
		{"model call on the app's path", BenchmarkModelCall, BenchmarkModelCallBare, 5000},
		{"person named inside a turn", BenchmarkIdentify, BenchmarkIdentifyBare, 400},
	}
	best := func(f func(*testing.B)) float64 {
		return float64(testing.Benchmark(f).NsPerOp())
	}
	scale := best(BenchmarkOutboundBare) / referenceBareNs
	if scale < 1 {
		scale = 1
	}
	for _, c := range cases {
		with, bare := best(c.with), best(c.bare)
		for i := 0; i < 2; i++ {
			with, bare = lower(with, best(c.with)), lower(bare, best(c.bare))
		}
		added, budget := with-bare, c.budgetNs*scale
		t.Logf("%s: %.0f ns added (%.0f with, %.0f bare), budget %.0f ns on this machine", c.name, added, with, bare, budget)
		if added > budget {
			t.Errorf("%s adds %.0f ns, over its %.0f ns budget", c.name, added, budget)
		}
	}
}

func lower(a, b float64) float64 {
	if b < a {
		return b
	}
	return a
}
