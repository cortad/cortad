using System.Text.Json;

namespace Cortad.Tests;

public class PathsTests
{
    [Fact]
    public void ModelCallsAreDecidedAsNodeDecidesThem()
    {
        using var cases = JsonDocument.Parse(File.ReadAllText(Fixture()));
        var count = 0;
        foreach (var c in cases.RootElement.EnumerateArray())
        {
            var method = c.GetProperty("method").GetString();
            var urlPath = c.GetProperty("path").GetString()!;
            var host = c.GetProperty("host").GetString()!;
            var isModel = c.GetProperty("api").ValueKind != JsonValueKind.Null;
            Assert.True(
                (method == "POST" && ModelPaths.IsModel(urlPath, host)) == isModel,
                $"{method} {host}{urlPath}: Node says model call {isModel}");
            count++;
        }
        Assert.True(count >= 30);
    }

    static string Fixture()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var file = Path.Combine(dir.FullName, "test", "fixtures", "paths.json");
            if (File.Exists(file)) return file;
        }
        throw new FileNotFoundException("test/fixtures/paths.json");
    }
}
