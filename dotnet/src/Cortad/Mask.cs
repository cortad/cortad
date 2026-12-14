using System.Buffers;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace Cortad;

/// <summary>
/// Masks the strings of a body as it crossed the network: JSON value by value, each event of a stream
/// or line of NDJSON the same way, and anything else as words. What is not masked is written as it
/// came, escapes and number spellings included.
/// </summary>
internal static class Mask
{
    // Names whose values are ids, digests and kinds a mask must never touch (js/encode.mjs). `user` is not
    // one: in a provider's body it is the app's own name for a person, often an email.
    static readonly HashSet<string> Keep = new(StringComparer.Ordinal)
    {
        "id", "conversation", "model", "provider", "host", "role", "type", "finish", "method", "kind", "name",
        "tool_call_id", "tool_use_id", "call_id", "toolUseId", "object", "finish_reason", "stop_reason", "finishReason",
        "event", "index", "item_id", "response_id", "previous_response_id", "responseId", "modelVersion", "status",
        "system_fingerprint",
    };

    /// <summary>An image or a sound sent inline, as its size: its bytes never leave the app, as js/capture/read.mjs reads them.</summary>
    static string? Inline(string value, string? key)
    {
        if (value.Length <= 2048) return null;
        var dataUrl = value.StartsWith("data:", StringComparison.Ordinal) && value.IndexOf(";base64,", StringComparison.Ordinal) is > 5 and var at
            && value.AsSpan(5, at - 5).IndexOfAnyExcept(MediaType) < 0;
        var base64 = key == "data" && value.AsSpan(0, 2048).IndexOfAnyExcept(Base64) < 0;
        return dataUrl || base64 ? $"[inline {Math.Round(value.Length * 3 / 4.0 / 1024, MidpointRounding.AwayFromZero)} KB]" : null;
    }

    static readonly SearchValues<char> MediaType = SearchValues.Create("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_/+.-");
    static readonly SearchValues<char> Base64 = SearchValues.Create("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/= \t\n\v\f\r");

    // The writer's depth must match the reader's, or a body the reader accepts breaks the writer.
    const int MostDepth = 1024;

    static readonly JsonReaderOptions Reading = new() { MaxDepth = MostDepth };

    static readonly JsonWriterOptions Writing = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping, SkipValidation = true, MaxDepth = MostDepth };

    public static string Body(ReadOnlySpan<byte> body, string? type, Clean? clean = null)
    {
        if (body.IsEmpty) return "";
        var mask = clean ?? Clean.Plain;
        var text = Encoding.UTF8.GetString(body);
        var trimmed = text.Trim();
        if (trimmed.Length > 0 && (trimmed[0] is '{' or '[') && TryJson(trimmed, mask, out var masked)) return masked;
        var lines = (type?.Contains("event-stream", StringComparison.Ordinal) ?? false)
            || (type?.Contains("ndjson", StringComparison.Ordinal) ?? false)
            || trimmed.StartsWith("data:", StringComparison.Ordinal)
            || trimmed.StartsWith("event:", StringComparison.Ordinal)
            || trimmed.StartsWith('{');
        return lines ? string.Join('\n', text.Split('\n').Select(line => Line(line, mask))) : mask.Scrub(text);
    }

    /// <summary>
    /// The values of plain traits, masked, under the names they came with. With health on, a trait
    /// Health.Keyed names goes whole.
    /// </summary>
    public static Dictionary<string, object?> Traits(IReadOnlyDictionary<string, object?> traits, Clean? clean = null)
    {
        var mask = clean ?? Clean.Plain;
        var keys = mask.MasksKeys ? new Holder(-1, null) : null;
        var masked = new Dictionary<string, object?>(traits.Count);
        foreach (var (name, value) in traits)
        {
            masked[keys?.Key(name, mask) ?? name] = mask.Label(name) is { } label ? Whole(value, label) : value is string s ? mask.Scrub(s) : value;
        }
        return masked;
    }

    static object? Whole(object? value, string label) => value is null or bool or "" ? value : $"[redacted:{label}]";

    static string Line(string line, Clean clean)
    {
        var prefix = "";
        var payload = line;
        if (line.StartsWith("data:", StringComparison.Ordinal))
        {
            payload = line[5..];
            prefix = "data:";
            if (payload.StartsWith(' '))
            {
                payload = payload[1..];
                prefix = "data: ";
            }
        }
        else if (line.Length == 0 || line.StartsWith("event:", StringComparison.Ordinal) || line.StartsWith("id:", StringComparison.Ordinal) || line[0] == ':')
        {
            return line;
        }
        var trimmed = payload.TrimEnd('\r');
        return TryJson(trimmed, clean, out var masked)
            ? prefix + masked + payload[trimmed.Length..]
            : prefix + clean.Scrub(payload);
    }

    static bool TryJson(string json, Clean clean, out string masked)
    {
        masked = "";
        var bytes = Encoding.UTF8.GetBytes(json);
        bytes = JsonBytes.Repair(bytes) ?? bytes;
        var output = new ArrayBufferWriter<byte>(bytes.Length + 32);
        try
        {
            using var writer = new Utf8JsonWriter(output, Writing);
            var reader = new Utf8JsonReader(bytes, Reading);
            string? key = null, label = null;
            // Inside an object or array under a key Health.Keyed names: the label every value in it goes as,
            // until a keyed key further down gives its own. The labels outside wait on the stack.
            string? whole = null;
            var wholeDepth = 0;
            Stack<(string? Label, int Depth)>? outer = null;
            // Where keys are masked, which health implies: the objects and lists open around the reader.
            var open = clean.MasksKeys ? new Stack<Holder>() : null;
            HashSet<long>? tools = null;
            while (reader.Read())
            {
                switch (reader.TokenType)
                {
                    case JsonTokenType.PropertyName:
                        key = reader.GetString()!;
                        if (open is null)
                        {
                            writer.WritePropertyName(key);
                            continue;
                        }
                        var holder = open.Peek();
                        label = clean.Label(key);
                        if (label == "name" && Health.Bare(key) && (holder.At is { } at && Health.Naming.Contains(at) || (tools ??= ToolObjects(bytes)).Contains(holder.Start))) label = null;
                        writer.WritePropertyName(holder.Key(key, clean));
                        continue;
                    case JsonTokenType.String:
                        WriteString(writer, ref reader, bytes, key, clean, label ?? whole);
                        break;
                    case JsonTokenType.Number when (label ?? whole) is { } numbered:
                        writer.WriteStringValue($"[redacted:{numbered}]");
                        break;
                    case JsonTokenType.StartObject or JsonTokenType.StartArray:
                        if (label is { } under)
                        {
                            if (whole is not null) (outer ??= new()).Push((whole, wholeDepth));
                            (whole, wholeDepth) = (under, reader.CurrentDepth);
                        }
                        var isObject = reader.TokenType == JsonTokenType.StartObject;
                        if (open is not null)
                        {
                            open.Push(new Holder(isObject ? reader.TokenStartIndex : -1, key ?? (open.Count > 0 ? open.Peek().At : null)));
                        }
                        if (isObject) writer.WriteStartObject();
                        else writer.WriteStartArray();
                        break;
                    case JsonTokenType.EndObject or JsonTokenType.EndArray:
                        open?.Pop();
                        if (reader.TokenType == JsonTokenType.EndObject) writer.WriteEndObject();
                        else writer.WriteEndArray();
                        if (whole is not null && reader.CurrentDepth == wholeDepth)
                        {
                            (whole, wholeDepth) = outer is { Count: > 0 } ? outer.Pop() : (null, 0);
                        }
                        break;
                    default:
                        writer.WriteRawValue(reader.ValueSpan, skipInputValidation: true);
                        break;
                }
                key = label = null;
            }
            writer.Flush();
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException)
        {
            return false;
        }
        masked = Encoding.UTF8.GetString(output.WrittenSpan);
        return true;
    }

    // Where a body names a tool: the start of each object that holds one of Health.ToolKeys with an
    // object under it (or a string under "arguments"), or a type in Health.ToolTypes. Read once, and
    // only for a body with a bare name in it.
    static HashSet<long> ToolObjects(byte[] bytes)
    {
        var found = new HashSet<long>();
        var open = new Stack<long>();
        var reader = new Utf8JsonReader(bytes, Reading);
        var type = false;
        string? tool = null;
        while (reader.Read())
        {
            switch (reader.TokenType)
            {
                case JsonTokenType.StartObject:
                    if (tool is not null) found.Add(open.Peek());
                    open.Push(reader.TokenStartIndex);
                    break;
                case JsonTokenType.StartArray:
                    open.Push(-1);
                    break;
                case JsonTokenType.EndObject or JsonTokenType.EndArray:
                    open.Pop();
                    break;
                case JsonTokenType.PropertyName:
                    var key = reader.GetString()!;
                    tool = Health.ToolKeys.Contains(key) ? key : null;
                    type = key == "type";
                    continue;
                case JsonTokenType.String when tool == "arguments" || type && Health.ToolTypes.Contains(reader.GetString()!):
                    found.Add(open.Peek());
                    break;
            }
            type = false;
            tool = null;
        }
        return found;
    }

    /// <summary>
    /// An object or a list being written: where an object starts, the key it sits under (a list hands its
    /// own on to what it holds), and the keys it has written.
    /// </summary>
    sealed class Holder(long start, string? at)
    {
        HashSet<string>? _used;

        public long Start => start;

        public string? At => at;

        // A key masked as words are, but a kept name. Two keys of one object masked alike are told apart by a count.
        public string Key(string key, Clean clean)
        {
            var masked = Keep.Contains(key) ? key : clean.Key(key);
            var name = masked;
            _used ??= new(StringComparer.Ordinal);
            for (var n = 2; masked != key && _used.Contains(name); n++) name = $"{masked} {n}";
            _used.Add(name);
            return name;
        }
    }

    static void WriteString(Utf8JsonWriter writer, ref Utf8JsonReader reader, byte[] source, string? key, Clean clean, string? label)
    {
        var value = reader.GetString()!;
        var scrubbed = Masked(value, key, clean, label);
        if (scrubbed != value)
        {
            writer.WriteStringValue(scrubbed);
            return;
        }
        // The string as it was written, quotes and escapes included.
        var raw = source.AsSpan((int)reader.TokenStartIndex, reader.ValueSpan.Length + 2);
        writer.WriteRawValue(raw, skipInputValidation: true);
    }

    // Under a key Health.Keyed names, every string goes as the label, kept names too, and a keyed key
    // further down gives its own, as js/encode.mjs masks it. A bare name that names a tool has none.
    static string Masked(string value, string? key, Clean clean, string? label)
    {
        if (label is not null) return Redacted(value, label);
        return Inline(value, key) ?? (key is not null && Keep.Contains(key) ? clean.Kept(value) : clean.Scrub(value));
    }

    static string Redacted(string value, string label) => value.Length == 0 ? value : $"[redacted:{label}]";
}
