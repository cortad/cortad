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

    public function testTheHeaderTheAppNamesNamesThePerson(): void
    {
        $this->assertSame(['u-1', 'header', '', ''], self::read(['HTTP_X_USER_ID' => 'u-1']));
        $this->assertSame(['', '', '', ''], self::read(['HTTP_X_USER_ID' => str_repeat('x', 201)]), 'an id longer than the limit is not one');
    }

    public function testAHeaderTheServerJoinedNamesNoOne(): void
    {
        $this->assertSame(['', '', '', ''], self::read(['HTTP_X_USER_ID' => 'attacker, real-id']));
        $this->assertSame(['real-id', 'header', '', ''], self::read(['HTTP_X_USER_ID' => 'real-id']));
    }

    public function testNothingAClientSendsNamesAPerson(): void
    {
        putenv('CORTAD_USER_HEADER');
        try {
            $server = ['HTTP_X_USER_ID' => 'u-1', 'HTTP_AUTHORIZATION' => 'Bearer ' . self::token(['sub' => 'sub-1']), 'HTTP_COOKIE' => 'sid=abcdefgh12345; __session=' . urlencode(self::token(['sub' => 'jwt-user'])), 'CONTENT_TYPE' => 'application/json', 'CONTENT_LENGTH' => '60'];
            $this->assertSame(['', '', 'c-abc', 'request'], self::read($server, '{"userId":"u-2","user":"ana","conversationId":"c-abc"}'));
        } finally {
            putenv('CORTAD_USER_HEADER=X-User-Id');
        }
    }

    public function testTheBodyNamesTheConversation(): void
    {
        $server = ['CONTENT_TYPE' => 'application/json; charset=utf-8', 'CONTENT_LENGTH' => '60'];
        $this->assertSame(['', '', 'c-abc', 'request'], self::read($server, '{"user_id":42,"conversationId":"c-abc"}'));
        $this->assertSame(['', '', 'thread-9', 'request'], self::read($server, '{"thread_id":"thread-9"}'));
        $this->assertSame(['', '', 'chat-id-1', 'request'], self::read($server, '{"id":"chat-id-1","messages":[]}'));
    }

    public function testABodyThatIsNotJsonOrIsTooBigIsNotRead(): void
    {
        $this->assertSame(['', '', '', ''], self::read(['CONTENT_TYPE' => 'text/plain'], '{"chatId":"chat-text-1"}'));
        $this->assertSame(['', '', '', ''], self::read(['CONTENT_TYPE' => 'application/json', 'CONTENT_LENGTH' => (string) (300 << 10)], '{"chatId":"chat-big-1"}'));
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
        yield 'the tag\'s cookie, up to its first dot' => [['HTTP_COOKIE' => 'cortad_visit=0f0e0d0c-cccc.w1.p1'], '0f0e0d0c-cccc'];
        yield 'content-language, from another host of the site' => [['HTTP_CONTENT_LANGUAGE' => 'ar, x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc', 'HTTP_SEC_FETCH_SITE' => 'same-site', 'HTTP_COOKIE' => 'cortad_visit=1111bbbb.w.p'], '01937c4e-7b3c-7d4e-9f00-123456789abc'];
        yield 'content-language, from the same origin' => [['HTTP_CONTENT_LANGUAGE' => 'x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc', 'HTTP_SEC_FETCH_SITE' => 'same-origin'], '01937c4e-7b3c-7d4e-9f00-123456789abc'];
        yield 'content-language from another site' => [['HTTP_CONTENT_LANGUAGE' => 'x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc', 'HTTP_SEC_FETCH_SITE' => 'cross-site', 'HTTP_COOKIE' => 'cortad_visit=1111bbbb.w.p'], '1111bbbb'];
        yield 'content-language with no Sec-Fetch-Site' => [['HTTP_CONTENT_LANGUAGE' => 'x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc'], ''];
        yield 'the visit as a uuid, no BCP 47 tag' => [['HTTP_CONTENT_LANGUAGE' => 'x-cortad-01937c4e-7b3c-7d4e-9f00-123456789abc', 'HTTP_SEC_FETCH_SITE' => 'same-site'], ''];
        yield 'a language that is not a visit' => [['HTTP_CONTENT_LANGUAGE' => 'x-cortad-01937C4E-7B3C7D4E-9F001234-56789ABC', 'HTTP_SEC_FETCH_SITE' => 'same-site'], ''];
    }
}
