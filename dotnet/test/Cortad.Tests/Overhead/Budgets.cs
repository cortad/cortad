using Xunit.Abstractions;

namespace Cortad.Tests;

/// <summary>Runs when CORTAD_BUDGETS is set (CI sets CI): the costs are timed, not asserted, on a machine that is busy.</summary>
public sealed class BudgetFactAttribute : FactAttribute
{
    public BudgetFactAttribute()
    {
        if (Environment.GetEnvironmentVariable("CI") is null && Environment.GetEnvironmentVariable("CORTAD_BUDGETS") is null)
        {
            Skip = "set CORTAD_BUDGETS=1 to measure";
        }
    }
}

/// <summary>
/// Holds Cortad's cost on the app's path to its budget, measured against the same work done bare. The
/// budgets are set on the machine the README measures; a slower one, such as a CI
/// runner, scales them by how much slower it does the same bare work, as the Go and npm benchmarks do. Twice: Cortad's own work with nothing else in the way, and the
/// whole round trip through a real server and a real connection, which has the framework's cost of
/// writing events and the noise of loopback.
/// </summary>
public class Budgets(ITestOutputHelper output) : RuntimeTest
{
    [BudgetFact]
    public async Task OverheadBudgets()
    {
        var inline = new Inline();
        var step = new Turn();
        // The bare outbound request and the bare round trip on the machine the budgets were set on.
        const double ReferenceBareNs = 285, ReferenceTripNs = 31400;
        var scale = Math.Max(1, Inline.Cost(inline.OutsideATurn()).Bare / ReferenceBareNs);
        output.WriteLine($"Budgets scaled by {scale:F2} on this machine.");
        var own = new (string Name, (Action With, Action Bare) Path, double BudgetNs)[]
        {
            ("incoming request without a model call", inline.Incoming(), 3000),
            ("outbound request outside a turn", inline.OutsideATurn(), 1000),
            ("outbound request kept as a step", inline.AsAStep(step), 3000),
            ("model call on the app's path", inline.ModelCall(), 10000),
        };
        var over = new List<string>();
        output.WriteLine("Cortad's own work:");
        foreach (var (name, path, budget) in own) Measure(name, path, budget * scale, over);

        // Off, so the turn it ends is given back and no thread sends it.
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", null);
        Runtime.Reset();
        Measure("end of a request that called a model", inline.EndOfARequestThatCalledAModel(), 5000 * scale, over);
        Environment.SetEnvironmentVariable("CORTAD_API_KEY", Sink.Key);
        Runtime.Reset();

        await using var rig = await Rig.Start();
        var wholeStep = new Turn();
        var whole = new (string Name, Action Path, double BudgetNs)[]
        {
            ("incoming request without a model call", rig.Incoming, 8000),
            ("outbound request outside a turn", rig.OutboundOutsideATurn, 6000),
            ("outbound request kept as a step", () => rig.OutboundAsAStep(wholeStep), 6000),
            ("model call on the app's path", rig.ModelCall, 12000),
        };
        var tripScale = Math.Max(1, Rig.Cost(rig.Incoming).Bare / ReferenceTripNs);
        output.WriteLine($"Round trip through a real server and connection, budgets scaled by {tripScale:F2}:");
        foreach (var (name, path, budget) in whole)
        {
            var (added, with, bare) = Settled(() => Rig.Cost(path), budget * tripScale);
            output.WriteLine($"  {name}: {added:F0} ns added ({with:F0} with, {bare:F0} bare)");
            if (added > budget * tripScale) over.Add($"round trip, {name} adds {added:F0} ns, over its {budget * tripScale:F0} ns budget");
        }
        Assert.Empty(over);
    }

    void Measure(string name, (Action With, Action Bare) path, double budget, List<string> over)
    {
        var (added, with, bare) = Settled(() => Inline.Cost(path), budget);
        output.WriteLine($"  {name}: {added:F0} ns added ({with:F0} with, {bare:F0} bare)");
        if (added > budget) over.Add($"{name} adds {added:F0} ns, over its {budget:F0} ns budget");
    }

    // A shared runner's noise lands on one reading, a regression on every one: a figure over its budget
    // is measured again, up to twice, before it fails, as the npm and capture benches do.
    static (double Added, double With, double Bare) Settled(Func<(double Added, double With, double Bare)> cost, double budget)
    {
        var reading = cost();
        for (var again = 0; again < 2 && reading.Added > budget; again++) reading = cost();
        return reading;
    }
}
