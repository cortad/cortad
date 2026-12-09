using System.Text;
using System.Text.Json;

namespace Cortad.Tests;

public class InferTests
{
    static string Jwt(string claims) => "eyJhbGciOiJub25lIn0." + Convert.ToBase64String(Encoding.UTF8.GetBytes(claims)).TrimEnd('=').Replace('+', '-').Replace('/', '_') + ".sig";

    static Turn Read(RequestFacts facts)
    {
        var turn = new Turn();
        Infer.Read(turn, facts);
        return turn;
    }

    [Fact]
    public void ThePersonIsTheHeaderThenTheBodyThenTheTokenThenTheSession()
    {
        var body = Encoding.UTF8.GetBytes("""{"userId":"body-user","user_id":"later"}""");
        Assert.Equal(("header-user", "header"), Person(new() { UserHeader = "header-user", Body = body }));
        Assert.Equal(("body-user", "body"), Person(new() { Body = body, Authorization = "Bearer " + Jwt("""{"sub":"token-user"}""") }));
        Assert.Equal(("token-user", "token"), Person(new() { Authorization = "Bearer " + Jwt("""{"sub":"token-user"}""") }));
        Assert.Equal(("token-user", "token"), Person(new() { Cookie = "a=b; __session=" + Uri.EscapeDataString(Jwt("""{"sub":"token-user"}""")) }));
        Assert.Equal(("sid:abcdefgh12", "session"), Person(new() { Cookie = "theme=dark; sid=abcdefgh12" }));
        Assert.Equal(("", ""), Person(new() { Cookie = "theme=dark" }));
    }

    [Fact]
    public void ANumberOrAStringBodyUserIsAnIdAndAnObjectIsNot()
    {
        Assert.Equal(("12345", "body"), Person(new() { Body = Encoding.UTF8.GetBytes("""{"user_id":12345}""") }));
        Assert.Equal(("ana", "body"), Person(new() { Body = Encoding.UTF8.GetBytes("""{"user":"ana"}""") }));
        Assert.Equal(("", ""), Person(new() { Body = Encoding.UTF8.GetBytes("""{"user":{"id":"x"}}""") }));
    }

    [Fact]
    public void TheConversationIsTheBodyThenTheQueryThenThePath()
    {
        Assert.Equal(("c-body", "request"), Conversation(new() { Body = Encoding.UTF8.GetBytes("""{"chat_id":"c-body"}""") }));
        Assert.Equal(("c-chat-id", "request"), Conversation(new() { Body = Encoding.UTF8.GetBytes("""{"id":"c-chat-id","messages":[]}""") }));
        Assert.Equal(("", ""), Conversation(new() { Body = Encoding.UTF8.GetBytes("""{"id":"not-a-chat"}""") }));
        Assert.Equal(("c-query", "request"), Conversation(new() { Query = k => k == "threadId" ? "c-query" : null }));
        Assert.Equal(("abcd1234", "request"), Conversation(new() { Path = "/api/chats/abcd1234/messages" }));
        Assert.Equal(("", ""), Conversation(new() { Path = "/api/chats/short" }));
    }

    [Fact]
    public void TheVisitComesFromTheHeaderAndMustLookLikeOne()
    {
        Assert.Equal("0f0e0d0c-aaaa", Read(new() { VisitHeader = "0f0e0d0c-aaaa" }).Visit);
        Assert.Equal("", Read(new() { VisitHeader = "NOT A VISIT" }).Visit);
    }

    [Fact]
    public void AnAppsOwnIdentifyIsNotOverwritten()
    {
        var turn = new Turn { User = "app-user", UserSource = "app" };
        Infer.Read(turn, new RequestFacts { UserHeader = "header-user" });

        Assert.Equal(("app-user", "app"), (turn.User, turn.UserSource));
    }

    static (string, string) Person(RequestFacts facts)
    {
        using var body = facts.Body.IsEmpty ? null : JsonDocument.Parse(facts.Body);
        return Infer.Person(facts, body?.RootElement ?? default);
    }

    static (string, string) Conversation(RequestFacts facts)
    {
        using var body = facts.Body.IsEmpty ? null : JsonDocument.Parse(facts.Body);
        return Infer.Conversation(facts, body?.RootElement ?? default);
    }

    [Fact]
    public void ALoneSurrogateInAnIdIsReadAsTheReplacementCharacter()
    {
        const string lone = "\\ud83d";
        var body = Encoding.UTF8.GetBytes($$"""{"userId":"{{lone}}","conversationId":"{{lone}}"}""");
        var token = "Bearer " + Jwt($$"""{"sub":"{{lone}}"}""");

        var fromBody = Read(new() { Body = body });
        var fromToken = Read(new() { Authorization = token });

        Assert.Equal(("\uFFFD", "body", "\uFFFD"), (fromBody.User, fromBody.UserSource, fromBody.Conversation));
        Assert.Equal(("\uFFFD", "token"), (fromToken.User, fromToken.UserSource));
    }

    [Fact]
    public void ABodyWithBytesThatAreNotUtf8IsReadWithTheReplacementCharacter()
    {
        var body = Encoding.UTF8.GetBytes("""{"userId":"a""").Concat(new byte[] { 0xff }).Concat("\"}"u8.ToArray()).ToArray();

        Assert.Equal("a\uFFFD", Read(new() { Body = body }).User);
    }

    [Theory]
    [InlineData("12345678901234567890", "12345678901234567890")]
    [InlineData("1e21", "1e21")]
    [InlineData("1e999", "1e999")]
    [InlineData("-7", "-7")]
    public void ANumericIdIsTheDigitsAsTheyWereWritten(string written, string id) =>
        Assert.Equal(id, Read(new() { Body = Encoding.UTF8.GetBytes($$"""{"userId":{{written}}}""") }).User);

    [Fact]
    public void TheVisitFallsBackToTheCookieWhenTheHeaderIsNotOne()
    {
        Assert.Equal("0f0e0d0c-aaaa", Read(new() { VisitHeader = "NOT A VISIT", Cookie = "a=b; cortad_visit=0f0e0d0c-aaaa" }).Visit);
        Assert.Equal("", Read(new() { Cookie = "cortad_visit=nope" }).Visit);
    }
}
