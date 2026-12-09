using System.Diagnostics;

namespace Cortad.Tests;

public class ConsoleTests
{
    [Fact]
    public async Task AProgramWithNoWebServerIsWatchedOnARuntimeWithoutAspNetCore()
    {
        var configuration = new DirectoryInfo(AppContext.BaseDirectory.TrimEnd('/')).Parent!.Name;
        var program = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../Cortad.Console/bin", configuration, "net11.0/Cortad.Console.dll"));
        var runtime = await File.ReadAllTextAsync(Path.ChangeExtension(program, ".runtimeconfig.json"));

        using var run = Process.Start(new ProcessStartInfo("dotnet", ["exec", program]) { RedirectStandardOutput = true })!;
        var output = await run.StandardOutput.ReadToEndAsync();
        await run.WaitForExitAsync();

        Assert.DoesNotContain("AspNetCore", runtime);
        Assert.Equal("answer=True posts=1 signed=True aspnetcore=False", output.Trim());
    }
}
