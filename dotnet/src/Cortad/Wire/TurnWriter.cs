using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Cortad;

/// <summary>
/// Reads a finished turn into what crosses the wire: bodies decoded and masked, paths masked, the
/// person and the conversation as the digests every Cortad runtime makes of them. A call whose body no model API reads goes
/// as a step, its body never leaving. Runs on the sender's thread, never the app's.
/// </summary>
internal static class TurnWriter
{
    /// <summary>
    /// The turn as it goes, encoded once: a turn sent again after a refusal to retry carries the same
    /// bytes, since reading it empties what the app held. Empty for a turn none of whose calls was a
    /// model call.
    /// </summary>
    public static byte[] Encode(Turn turn, string release, string key, bool health = false)
    {
        lock (turn.Gate)
        {
            if (turn.Encoded is { } done) return done;
        }
        using var stream = new MemoryStream();
        bool any;
        using (var json = new Utf8JsonWriter(stream)) any = Write(json, turn, release, key, health);
        var encoded = any ? stream.ToArray() : [];
        lock (turn.Gate) turn.Encoded = encoded;
        return encoded;
    }

    /// <summary>
    /// What the app's id for a person or a conversation leaves as: an HMAC keyed with the API key, of
    /// which Cortad keeps only the SHA-256, so no one there can test a guessed id (an email, a phone number).
    /// </summary>
    internal static string Digest(string key, string kind, string id) =>
        Hex.Lower(HMACSHA256.HashData(Encoding.UTF8.GetBytes(key), Encoding.UTF8.GetBytes($"cortad:{kind}:{id}")));

    static bool Write(Utf8JsonWriter json, Turn turn, string release, string key, bool health)
    {
        Call[] calls;
        Step[] steps;
        ReadOnlyMemory<byte> delivered;
        string user, deliveredType, id;
        string[]? hidden;
        ReadIds(turn);
        lock (turn.Gate)
        {
            if (turn.Id.Length == 0) turn.Id = Guid.NewGuid().ToString();
            id = turn.Id;
            user = turn.User;
            calls = [.. turn.Calls];
            steps = [.. turn.Steps];
            deliveredType = turn.DeliveredType;
            delivered = turn.Delivered.Take();
            hidden = turn.Hidden?.ToArray();
        }
        var clean = Clean.For(health, hidden);
        var models = new List<(Call Call, ReadOnlyMemory<byte> Sent, ReadOnlyMemory<byte> Got)>();
        foreach (var call in calls)
        {
            ReadOnlyMemory<byte> sent, got;
            lock (call.Gate)
            {
                call.Taken = true;
                sent = call.Sent.Take();
                got = call.Got.Take();
            }
            if (sent.IsEmpty || ModelPaths.IsModelBody(call.Path, sent.Span)) models.Add((call, sent, got));
            else steps = [.. steps, new Step("POST", call.Host, call.Path, call.Status, call.Start, call.End)];
        }
        if (models.Count == 0) return false;
        json.WriteStartObject();
        json.WriteString("id", id);
        if (turn.Conversation.Length > 0)
        {
            json.WriteString("conversation", Digest(key, "conversation", turn.Conversation));
            json.WriteString("conversation_source", turn.ConversationSource);
        }
        if (user.Length > 0)
        {
            json.WriteString("user", Digest(key, "user", user));
            json.WriteString("user_source", turn.UserSource);
        }
        json.WriteNumber("start", turn.Start);
        Nonzero(json, "end", turn.End);
        Nonzero(json, "status", turn.Status);
        if (turn.Aborted) json.WriteBoolean("aborted", true);
        WriteProblem(json, "error", turn.Failure, clean);
        Optional(json, "visit", turn.Visit);
        Optional(json, "release", release);
        if (health) json.WriteString("mask", "health");
        if (user.Length > 0 && Traits.For(user) is { } traits) WriteTraits(json, Mask.Traits(traits, clean));
        if (!delivered.IsEmpty)
        {
            json.WriteStartObject("delivered");
            json.WriteString("type", deliveredType);
            json.WriteString("text", Mask.Body(delivered.Span, deliveredType, clean));
            json.WriteEndObject();
        }
        json.WriteStartArray("calls");
        foreach (var (call, sent, got) in models) WriteCall(json, call, sent, got, clean);
        json.WriteEndArray();
        if (steps.Length > 0) WriteSteps(json, steps, clean);
        json.WriteEndObject();
        return true;
    }

    // Who asked and in which conversation, read here and not when the request ended, so the app's
    // request path never parses a body. A body that cannot be read costs the turn its ids, nothing more.
    static void ReadIds(Turn turn)
    {
        RequestFacts? facts;
        ReadOnlyMemory<byte> body;
        lock (turn.Gate)
        {
            facts = turn.Facts;
            turn.Facts = null;
            body = turn.Body.Take();
        }
        if (facts is null) return;
        try
        {
            Infer.Read(turn, facts with { Body = body });
        }
        catch (Exception e)
        {
            Warnings.Once("ids", $"Deming could not read who asked in a request ({e.GetType().Name}: {e.Message}).");
        }
    }

    static void WriteCall(Utf8JsonWriter json, Call call, ReadOnlyMemory<byte> sent, ReadOnlyMemory<byte> got, Clean clean)
    {
        json.WriteStartObject();
        json.WriteString("host", call.Host);
        json.WriteString("path", clean.Scrub(call.Path));
        json.WriteNumber("status", call.Status);
        Optional(json, "type", call.Type);
        json.WriteString("sent", Mask.Body(sent.Span, "application/json", clean));
        json.WriteString("got", Mask.Body(Decode.Body(got, call.Encoding).Span, call.Type, clean));
        json.WriteNumber("start", call.Start);
        Nonzero(json, "first", call.First);
        Nonzero(json, "end", call.End);
        WriteProblem(json, "error", call.Failure, clean);
        json.WriteEndObject();
    }

    static void WriteSteps(Utf8JsonWriter json, Step[] steps, Clean clean)
    {
        json.WriteStartArray("steps");
        foreach (var step in steps)
        {
            json.WriteStartObject();
            json.WriteString("kind", "http");
            json.WriteString("method", step.Method);
            json.WriteString("host", step.Host);
            json.WriteString("path", clean.Scrub(step.Path));
            json.WriteNumber("status", step.Status);
            json.WriteNumber("start", step.Start);
            Nonzero(json, "end", step.End);
            json.WriteEndObject();
        }
        json.WriteEndArray();
    }

    static void WriteTraits(Utf8JsonWriter json, Dictionary<string, object?> traits)
    {
        json.WriteStartObject("properties");
        foreach (var (name, value) in traits)
        {
            json.WritePropertyName(name);
            switch (value)
            {
                case null: json.WriteNullValue(); break;
                case string s: json.WriteStringValue(s); break;
                case bool b: json.WriteBooleanValue(b); break;
                case sbyte or short or int or long: json.WriteNumberValue(Convert.ToInt64(value, CultureInfo.InvariantCulture)); break;
                case byte or ushort or uint or ulong: json.WriteNumberValue(Convert.ToUInt64(value, CultureInfo.InvariantCulture)); break;
                case float f: json.WriteNumberValue(f); break;
                case double d: json.WriteNumberValue(d); break;
                case decimal m: json.WriteNumberValue(m); break;
                default: json.WriteStringValue(value.ToString()); break;
            }
        }
        json.WriteEndObject();
    }

    static void WriteProblem(Utf8JsonWriter json, string name, Problem? problem, Clean clean)
    {
        if (problem is null) return;
        json.WriteStartObject(name);
        Optional(json, "name", problem.Name);
        Optional(json, "message", clean.Scrub(JsonBytes.Valid(problem.Message)));
        Nonzero(json, "status", problem.Status);
        json.WriteEndObject();
    }

    static void Optional(Utf8JsonWriter json, string name, string value)
    {
        if (value.Length > 0) json.WriteString(name, value);
    }

    static void Nonzero(Utf8JsonWriter json, string name, long value)
    {
        if (value != 0) json.WriteNumber(name, value);
    }
}
