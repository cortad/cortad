using System.Runtime.CompilerServices;

// The runtime is one per process, so tests that start and stop it cannot overlap.
[assembly: CollectionBehavior(DisableTestParallelization = true)]

namespace Cortad.Tests;

static class Quick
{
    [ModuleInitializer]
    internal static void Init()
    {
        Wire.Idle = TimeSpan.FromMilliseconds(5);
        Wire.BackoffUnit = TimeSpan.FromMilliseconds(5);
    }
}
