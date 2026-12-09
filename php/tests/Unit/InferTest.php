<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Inbound;
use Cortad\Infer;
use Cortad\Runtime;
use Cortad\Turn;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class InferTest extends TestCase
{
    private static function token(array $claims): string
    {
        $part = static fn (array $json) => rtrim(strtr(base64_encode(json_encode($json)), '+/', '-_'), '=');

        return $part(['alg' => 'none']) . '.' . $part($claims) . '.signature';
    }

    /** @return array{string, string, string, string} user, source, conversation, source */
    private static function read(array $server, string $body = ''): array
    {
        $inbound = Inbound::fromServer($server, static fn (): string => $body);
        $turn = Turn::request(static fn () => $inbound);
        Infer::apply($turn, $inbound);

        return [$turn->user, $turn->userSource, $turn->conversation, $turn->conversationSource];
    }

    public function testTheUserHeaderNamesThePerson(): void
    {
        $this->assertSame(['u-1', 'header', '', ''], self::read(['HTTP_X_USER_ID' => 'u-1']));
    }

    public function testTheBodyNamesThePersonAndTheConversation(): void
    {
        $server = ['CONTENT_TYPE' => 'application/json; charset=utf-8', 'CONTENT_LENGTH' => '60'];
        $this->assertSame(['42', 'body', 'c-abc', 'request'], self::read($server, '{"user_id":42,"conversationId":"c-abc"}'));
        $this->assertSame(['ana', 'body', 'thread-9', 'request'], self::read($server, '{"user":"ana","thread_id":"thread-9"}'));
        $this->assertSame(['', '', 'chat-id-1', 'request'], self::read($server, '{"id":"chat-id-1","messages":[]}'));
    }

    public function testABodyThatIsNotJsonOrIsTooBigIsNotRead(): void
    {
        $this->assertSame(['', '', '', ''], self::read(['CONTENT_TYPE' => 'text/plain'], '{"userId":"u"}'));
        $this->assertSame(['', '', '', ''], self::read(['CONTENT_TYPE' => 'application/json', 'CONTENT_LENGTH' => (string) (300 << 10)], '{"userId":"u"}'));
    }

    public function testTheSubjectOfABearerTokenNamesThePerson(): void
    {
        $this->assertSame(['sub-1', 'token', '', ''], self::read(['HTTP_AUTHORIZATION' => 'Bearer ' . self::token(['sub' => 'sub-1'])]));
    }

    public function testASessionCookieNamesThePerson(): void
    {
        $this->assertSame(['sid:abcdefgh12345', 'session', '', ''], self::read(['HTTP_COOKIE' => 'a=b; sid=abcdefgh12345']));
        $this->assertSame(['jwt-user', 'token', '', ''], self::read(['HTTP_COOKIE' => '__session=' . urlencode(self::token(['sub' => 'jwt-user']))]));
        $this->assertSame(['', '', '', ''], self::read(['HTTP_COOKIE' => 'laravel_session=abcdefgh12345']));
    }

    public function testTheConversationComesFromTheQueryOrThePath(): void
    {
        $this->assertSame(['', '', 'conv-12345', 'request'], self::read(['QUERY_STRING' => 'x=1&conversation_id=conv-12345']));
        $this->assertSame(['', '', 'abcdefgh-12', 'request'], self::read(['REQUEST_URI' => '/api/chats/abcdefgh-12/messages?x=1']));
        $this->assertSame(['', '', '', ''], self::read(['REQUEST_URI' => '/api/chats/short']));
    }

    #[DataProvider('visits')]
    public function testTheVisitComesFromTheHeaderOrTheCookie(array $server, string $visit): void
    {
        $inbound = Inbound::fromServer($server);
        $turn = Turn::request(static fn () => $inbound);
        Infer::apply($turn, $inbound);
        $this->assertSame($visit, $turn->visit);
    }

    /** @return iterable<string, array{array<string, string>, string}> */
    public static function visits(): iterable
    {
        yield 'header' => [['HTTP_X_CORTAD_VISIT' => '0f0e0d0c-aaaa'], '0f0e0d0c-aaaa'];
        yield 'cookie' => [['HTTP_COOKIE' => 'x=1; cortad_visit=0f0e0d0c-bbbb'], '0f0e0d0c-bbbb'];
        yield 'neither a visit' => [['HTTP_X_CORTAD_VISIT' => 'not a visit!'], ''];
    }
}
