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
    public void ThePersonIsTheSignedInUserThenTheHeaderTheAppNames()
    {
        Assert.Equal(("member-42", "request"), Person(new() { SignedIn = "member-42", UserHeader = "header-user" }));
        Assert.Equal(("header-user", "header"), Person(new() { UserHeader = "header-user" }));
        Assert.Equal(("", ""), Person(new() { UserHeader = new string('x', 201) }));
    }

    [Fact]
    public void NothingElseAClientSendsNamesAPerson()
    {
        var body = Encoding.UTF8.GetBytes("""{"userId":"body-user","user":"ana","conversationId":"c-1"}""");
        var turn = Read(new() { Body = body, Cookie = "sid=abcdefgh12; __session=" + Uri.EscapeDataString(Jwt("""{"sub":"token-user"}""")) });

        Assert.Equal(("", "", "c-1"), (turn.User, turn.UserSource, turn.Conversation));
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

    static (string, string) Person(RequestFacts facts) => Infer.Person(facts);

    static (string, string) Conversation(RequestFacts facts)
    {
        using var body = facts.Body.IsEmpty ? null : JsonDocument.Parse(facts.Body);
        return Infer.Conversation(facts, body?.RootElement ?? default);
    }

    [Fact]
    public void ALoneSurrogateInAnIdIsReadAsTheReplacementCharacter()
    {
        var body = Encoding.UTF8.GetBytes("""{"conversationId":"\ud83d"}""");

        Assert.Equal("\uFFFD", Read(new() { Body = body }).Conversation);
    }

    [Fact]
    public void ABodyWithBytesThatAreNotUtf8IsReadWithTheReplacementCharacter()
    {
        var body = Encoding.UTF8.GetBytes("""{"chatId":"a""").Concat(new byte[] { 0xff }).Concat("\"}"u8.ToArray()).ToArray();

        Assert.Equal("a\uFFFD", Read(new() { Body = body }).Conversation);
    }

    [Theory]
    [InlineData("12345678901234567890", "12345678901234567890")]
    [InlineData("1e21", "1e21")]
    [InlineData("1e999", "1e999")]
    [InlineData("-7", "-7")]
    public void ANumericIdIsTheDigitsAsTheyWereWritten(string written, string id) =>
        Assert.Equal(id, Read(new() { Body = Encoding.UTF8.GetBytes($$"""{"chatId":{{written}}}""") }).Conversation);

    [Fact]
    public void TheVisitFallsBackToTheCookieWhenTheHeaderIsNotOne()
    {
        Assert.Equal("0f0e0d0c-aaaa", Read(new() { VisitHeader = "NOT A VISIT", Cookie = "a=b; cortad_visit=0f0e0d0c-aaaa" }).Visit);
        Assert.Equal("", Read(new() { Cookie = "cortad_visit=nope" }).Visit);
        Assert.Equal("0f0e0d0c-aaaa", Read(new() { Cookie = "cortad_visit=0f0e0d0c-aaaa.w1.p1" }).Visit);
    }

    [Theory]
    [InlineData("ar, x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc", "01937c4e-7b3c-7d4e-9f00-123456789abc")]
    [InlineData("x-cortad-01937c4e-7b3c-7d4e-9f00-123456789abc", "")]
    [InlineData("x-cortad-01937C4E-7B3C7D4E-9F001234-56789ABC", "")]
    [InlineData("x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc-0", "")]
    public void ContentLanguageCarriesAVisitOnlyAsFourGroupsOf8(string language, string visit) =>
        Assert.Equal(visit, Read(new() { ContentLanguage = language, SecFetchSite = "same-site" }).Visit);

    [Theory]
    [InlineData("same-origin", "01937c4e-7b3c-7d4e-9f00-123456789abc")]
    [InlineData("cross-site", "1111bbbb")]
    [InlineData("none", "1111bbbb")]
    [InlineData(null, "1111bbbb")]
    public void ContentLanguageCarriesAVisitOnlyFromTheAppsOwnSite(string? site, string visit) =>
        Assert.Equal(visit, Read(new()
        {
            ContentLanguage = "x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc",
            SecFetchSite = site,
            Cookie = "cortad_visit=1111bbbb.w.p",
        }).Visit);
}
