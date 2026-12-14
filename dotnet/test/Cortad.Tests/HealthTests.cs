using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Cortad.Tests;

public class HealthTests
{
    static readonly JsonElement Fixture = JsonDocument.Parse(File.ReadAllText(PathsTests.Fixture("health.json"))).RootElement;

    static HashSet<string> Hidden(IEnumerable<string?> phrases)
    {
        var words = new HashSet<string>(StringComparer.Ordinal);
        Health.Hide(words, phrases);
        return words;
    }

    [Fact]
    public void HealthMaskingGivesTheFixture()
    {
        var health = Clean.For(true, null);
        foreach (var c in Fixture.GetProperty("texts").EnumerateArray())
        {
            Assert.Equal(c.GetProperty("masked").GetString(), health.Scrub(c.GetProperty("text").GetString()!));
        }
    }

    [Fact]
    public void HealthMaskingGivesTheFixtureBodies()
    {
        var health = Clean.For(true, null);
        foreach (var c in Fixture.GetProperty("bodies").EnumerateArray())
        {
            var body = c.GetProperty("body").GetRawText();
            var masked = Mask.Body(Encoding.UTF8.GetBytes(body), "application/json", health);
            Assert.True(JsonNode.DeepEquals(JsonNode.Parse(c.GetProperty("masked").GetRawText()), JsonNode.Parse(masked)), $"{body}\n gave {masked}");
        }
    }

    [Fact]
    public void KeysAreNamedAsTheFixtureNamesThem()
    {
        foreach (var c in Fixture.GetProperty("keys").EnumerateArray())
        {
            Assert.True(c.GetProperty("label").GetString() == Health.Keyed(c.GetProperty("key").GetString()), c.GetProperty("key").GetString());
        }
    }

    [Fact]
    public void HiddenWordsGiveTheFixture()
    {
        foreach (var c in Fixture.GetProperty("hidden").EnumerateArray())
        {
            var words = Hidden(c.GetProperty("words").EnumerateArray().Select(w => w.GetString()));
            Assert.Equal(c.GetProperty("masked").GetString(), Clean.For(false, words).Scrub(c.GetProperty("text").GetString()!));
        }
    }

    [Fact]
    public void HiddenWordsGiveTheFixtureBodiesKeysIncluded()
    {
        foreach (var c in Fixture.GetProperty("hiddenBodies").EnumerateArray())
        {
            var words = Hidden(c.GetProperty("words").EnumerateArray().Select(w => w.GetString()));
            var body = c.GetProperty("body").GetRawText();
            var masked = Mask.Body(Encoding.UTF8.GetBytes(body), "application/json", Clean.For(false, words));
            Assert.True(JsonNode.DeepEquals(JsonNode.Parse(c.GetProperty("masked").GetRawText()), JsonNode.Parse(masked)), $"{body}\n gave {masked}");
        }
    }

    [Fact]
    public void AtMostAHundredPhrasesAreHiddenEachCutToTwoHundredCharactersAndHideSaysWhenOneDidNotFit()
    {
        var words = new HashSet<string>(StringComparer.Ordinal);
        var cut = new HashSet<string>(StringComparer.Ordinal);

        Assert.True(Health.Hide(words, [.. Enumerable.Range(0, 100).Select(i => "name" + i), null, "   "]));
        Assert.True(Health.Hide(words, ["name7"]));
        Assert.False(Health.Hide(words, ["name100"]));
        Assert.False(Health.Hide(cut, [new string('a', 199) + "\U0001F600" + "tail"]));
        Assert.Equal(100, words.Count);
        Assert.Equal(new string('a', 199) + "\U0001F600", Assert.Single(cut));
    }

    [Fact]
    public void WithHealthOnABareNameGoesUnlessItNamesAToolAFunctionAnErrorOrASignal()
    {
        var clean = Clean.For(true, null);
        var masked = Mask.Body("""{"messages":[{"role":"user","name":"ana_ruiz"},{"type":"function","function":{"name":"lookup","arguments":"{\"name\": \"Ana Ruiz\"}"}}],"tools":[{"name":"book_visit","input_schema":{}},{"Name":"Clinic Desk"},{"name":"Jo Park","description":"care team","input":[],"args":"x"}],"error":{"name":"HTTPError"},"signals":[{"name":"thumbs_up"}]}"""u8, "application/json", clean);

        Assert.Equal("""{"messages":[{"role":"user","name":"[redacted:name]"},{"type":"function","function":{"name":"lookup","arguments":"{\"name\": \"[redacted:name]\"}"}}],"tools":[{"name":"book_visit","input_schema":{}},{"Name":"[redacted:name]"},{"name":"[redacted:name]","description":"care team","input":[],"args":"x"}],"error":{"name":"HTTPError"},"signals":[{"name":"thumbs_up"}]}""", masked);
    }

    [Fact]
    public void KeysMaskedAlikeInOneObjectAreToldApartAndAKeptNameStays()
    {
        var masked = Mask.Body("""{"2024-03-14":1,"03/14/2024":2,"14.03.2024":3,"id":"x","Ana":{"ana":1}}"""u8, "application/json", Clean.For(true, new[] { "Ana" }));

        Assert.Equal("""{"[redacted:date]":1,"[redacted:date] 2":2,"[redacted:date] 3":3,"id":"x","[redacted:hidden]":{"[redacted:hidden]":1}}""", masked);
    }

    [Fact]
    public void WithHealthOnEverythingUnderAKeyedKeyGoesWholeAndKeptNamesElsewhereStay()
    {
        var clean = Clean.For(true, Hidden(["Jane Doe"]));
        var masked = Mask.Body("""{"messages":[{"role":"user","name":"Jane","content":"Hi, my name is Jane Doe."},{"type":"tool_use","name":"lookup_patient","input":{"patient":{"name":"Jane","address":{"type":"home","street":"12 Main St","lines":["Flat 2",4],"verified":true},"id":"p-1"},"mrn":12345678,"reason":"refill for Jane"}}]}"""u8, "application/json", clean);

        Assert.Equal("""{"messages":[{"role":"user","name":"[redacted:name]","content":"Hi, my name is [redacted:name]."},{"type":"tool_use","name":"lookup_patient","input":{"patient":{"name":"[redacted:name]","address":{"type":"[redacted:address]","street":"[redacted:address]","lines":["[redacted:address]","[redacted:address]"],"verified":true},"id":"[redacted:name]"},"mrn":"[redacted:mrn]","reason":"refill for [redacted:hidden]"}}]}""", masked);
        Assert.Equal("""{"content":"my name is Jane Doe","patient_name":"Jane"}""", Mask.Body("""{"content":"my name is Jane Doe","patient_name":"Jane"}"""u8, "application/json"));
    }

    [Fact]
    public void WithHealthOnATraitThatNamesAPersonGoesWhole()
    {
        var traits = new Dictionary<string, object?> { ["first_name"] = "Ana", ["dob"] = 19500314, ["plan"] = "care", ["zip"] = "" };

        var masked = Mask.Traits(traits, Clean.For(true, null));

        Assert.Equal(new Dictionary<string, object?> { ["first_name"] = "[redacted:name]", ["dob"] = "[redacted:date]", ["plan"] = "care", ["zip"] = "" }, masked);
    }

    [Fact]
    public void HealthMaskingStaysLinearOnHostileText()
    {
        var health = Clean.For(true, null);
        health.Scrub("Dr. Okafor, aged 91, MRN: 12345678");
        var size = 64 << 10;
        var spaces = new string(' ', size);
        string[] hostile =
        [
            $"Hi{spaces}1", $"zip{spaces}x", $"Member{spaces}x", $"aged{spaces}x", $"my name is{spaces}1", $"Fax{spaces}x",
            "www." + new string('.', size),
            "fingerprint:" + new string('a', size),
            "data:image/png;base64," + new string('A', size),
            string.Concat(Enumerable.Repeat("a:", size / 2)),
            string.Concat(Enumerable.Repeat("\"zip\":\"\",", size / 9)),
            "{\"zip\": " + string.Concat(Enumerable.Repeat("[\"", size / 2)),
            string.Concat(Enumerable.Repeat("{\"name\":\"a\",", size / 12)),
            "{\"name\": 1, " + string.Concat(Enumerable.Repeat("\"type\":", size / 7)),
        ];
        foreach (var text in hostile)
        {
            var clock = Stopwatch.StartNew();
            var masked = health.Scrub(text);

            Assert.True(clock.ElapsedMilliseconds < 500, $"{text[..12].Trim()}: {clock.ElapsedMilliseconds} ms");
            Assert.NotEqual("[redacted:unscanned]", masked);
        }
    }

    // js/health.mjs's own mask, run by Node on the same random texts, with health on and with hidden words.
    [Fact]
    public void ThreeThousandRandomTextsMaskAsTheNpmPackageMasksThem()
    {
        string[] pieces = ["Dr. ", "Mrs ", "my name is ", "Name: ", "Patient: ", "Hi ", "my son ", "I'm ", "called ", "Jane", "Doe", "JANE", "jane doe", "José", "GARCÍA", "Josée", "O'Brien-Hall", "李伟", "03/14/1950", "2024-03-14T09:00:00Z", "March 3, 2024", "5 Jan. 2024", "3rd of May", "93 years old", "aged 91", "MRN: ", "12345678", "W123456789", "member ID ", "#A-77812", "12 Main St", "1600 Pennsylvania Avenue", "IL 62704", "SW1A 1AA", "zip: ", "90210-1234", "https://portal.example.com/p/42?x=1", "www.example.org/r", "\"first_name\": \"", "\"name\": \"", "\"", ", ", ". ", " ", "\t", "\n", "\x00A0", "\x2019", "\x00E9", "ana@example.com", "+1 (415) 555-0100", "x", "1", "-", ":"];
        string[] words = ["Jane Doe", "José García", "李伟"];
        var random = new Random(11);
        var texts = Enumerable.Range(0, 3000).Select(_ => string.Concat(Enumerable.Range(0, 2 + random.Next(8)).Select(_ => pieces[random.Next(pieces.Length)]))).ToArray();
        var module = JsonSerializer.Serialize(new Uri(Path.Combine(MaskingTests.Root(), "js", "health.mjs")).AbsoluteUri);
        var script = $"import {{ cleaner }} from {module}; const all = JSON.parse(await new Response(process.stdin).text()); const health = cleaner(true), hidden = cleaner(false, new Set({JsonSerializer.Serialize(words)})); process.stdout.write(JSON.stringify([all.map(health), all.map(hidden)]));";
        var node = JsonSerializer.Deserialize<string[][]>(MaskingTests.Node(script, JsonSerializer.Serialize(texts)))!;
        var health = Clean.For(true, null);
        var hidden = Clean.For(false, words);
        for (var i = 0; i < texts.Length; i++)
        {
            Assert.True(node[0][i] == health.Scrub(texts[i]), $"{JsonSerializer.Serialize(texts[i])}: Node {JsonSerializer.Serialize(node[0][i])}, .NET {JsonSerializer.Serialize(health.Scrub(texts[i]))}");
            Assert.True(node[1][i] == hidden.Scrub(texts[i]), $"{JsonSerializer.Serialize(texts[i])}: Node {JsonSerializer.Serialize(node[1][i])}, .NET {JsonSerializer.Serialize(hidden.Scrub(texts[i]))}");
        }
    }
}
