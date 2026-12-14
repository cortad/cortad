<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Mask;
use Cortad\RawTurn;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class MaskTest extends TestCase
{
    /** @return iterable<string, array{string, string}> */
    public static function words(): iterable
    {
        yield 'email' => ['mail ana@example.com now', 'mail [redacted:email] now'];
        yield 'a card that passes Luhn' => ['card 4111 1111 1111 1111 ok', 'card [redacted:card] ok'];
        yield 'an order number that does not' => ['order 1234 5678 9012 3456 ok', 'order 1234 5678 9012 3456 ok'];
        yield 'an api key' => ['key sk-proj-abcdefghijklmnop1234', 'key [redacted:apikey]'];
        yield 'a bearer token' => ['Authorization: Bearer abc.def.ghijk', 'Authorization: [redacted:auth]'];
        yield 'a social security number' => ['ssn 123-45-6789', 'ssn [redacted:ssn]'];
        yield 'a private key' => ["-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY----- after", '[redacted:key] after'];
        yield 'a token in a url' => ['postgres://user:hunter2@db.local/app', '[redacted:url-cred]db.local/app'];
        yield 'a json web token' => ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', '[redacted:jwt]'];
        yield 'an aws key' => ['AKIAIOSFODNN7EXAMPLE', '[redacted:aws]'];
        yield 'a github token' => ['ghp_abcdefghijklmnopqrstuvwxyz0123', '[redacted:github]'];
        yield 'an ip address' => ['from 192.168.10.4 today', 'from [redacted:ip] today'];
        yield 'a phone number' => ['call +44 20 7946 0958 please', 'call [redacted:phone] please'];
        yield 'a local phone number' => ['call 0792004566 or 020 7946 0958', 'call [redacted:phone] or [redacted:phone]'];
        yield 'a local phone number alone' => ['call 0792004566 now', 'call [redacted:phone] now'];
        yield 'a decimal after an equals sign' => ['p=0.0123456789', 'p=0.0123456789'];
        yield 'a decimal after a word' => ['confidence 0.0123456789', 'confidence 0.0123456789'];
        yield 'a local phone number after an abbreviation' => ['Tel.0792004566', 'Tel.[redacted:phone]'];
        yield 'a date and the hour after it' => ['05-11-2026 09:15', '05-11-2026 09:15'];
        yield 'a date and a time in a sentence' => ['on 01-02-2024 10:30 the call', 'on 01-02-2024 10:30 the call'];
        yield 'a French number' => ['06-12-34-56-78', '[redacted:phone]'];
        yield 'a Japanese number' => ['090-1234-5678', '[redacted:phone]'];
        yield 'a local number grouped like a date' => ['call 07-92-004566 now', 'call [redacted:phone] now'];
        yield 'a local number after a date' => ['05-11-2026 0792004566', '05-11-2026 [redacted:phone]'];
        yield 'a local number after an order number' => ['order 12345 0792004566', 'order 12345 [redacted:phone]'];
        yield 'an ssn after an order number' => ['order 12345 123-45-6789', 'order 12345 [redacted:ssn]'];
        yield 'a UK number that starts inside a card candidate' => ['ref 123456789 020 7946 0958', 'ref 123456789 [redacted:phone]'];
        yield 'a spaced local number after a date, masked with it' => ['on 05-12-2026 07 92 00 45 66', 'on [redacted:phone]'];
        yield 'a spaced local number after an account number' => ['account 1234567890 07 92 00 45 66', 'account 1234567890 [redacted:phone]'];
        yield 'a UK number after a date, masked with it' => ['05-11-2026 020 7946 0958', '[redacted:phone]'];
        yield 'a US number before a count' => ['415-555-0100 1234', '[redacted:phone] 1234'];
        yield 'a local number before an order number' => ['0792004566 12345', '[redacted:phone] 12345'];
        yield 'a UK number before a count' => ['020 7946 0958 12', '[redacted:phone] 12'];
        yield 'a local number after a date and a no-break space' => ["05-11-2026\u{A0}0792004566", "05-11-2026\u{A0}[redacted:phone]"];
        yield 'a spaced local phone number after an abbreviation' => ['Tel.020 7946 0958', 'Tel.[redacted:phone]'];
        yield 'an iban' => ['pay GB82WEST12345698765432 now', 'pay [redacted:iban] now'];
        yield 'words that carry nothing' => ['Is my claim open?', 'Is my claim open?'];
        yield 'a bearer token after a no-break space' => ["Bearer\u{A0}abcdefghijklmnop", '[redacted:auth]'];
        yield 'a bearer token after an em space' => ["Bearer\u{2003}abcdefghijklmnop", '[redacted:auth]'];
        yield 'a bearer token after a byte order mark' => ["Bearer\u{FEFF}abcdefghijklmnop", '[redacted:auth]'];
        yield 'a word that only looks like a space to the eye' => ["Bearer\u{200B}abcdefghijklmnop", "Bearer\u{200B}abcdefghijklmnop"];
        yield 'a url whose user holds a no-break space is not one credential' => ["postgres://us\u{A0}er:hunter2@db.local/app", "postgres://us\u{A0}er:[redacted:email]/app"];
        yield 'bytes that are not utf-8' => ["caf\xE9 ana@example.com", "caf\xE9 [redacted:email]"];
    }

    #[DataProvider('words')]
    public function testScrub(string $in, string $out): void
    {
        $this->assertSame($out, Mask::scrub($in));
    }

    public function testJsonIsMaskedValueByValueAndKeepsItsIds(): void
    {
        $body = Mask::body('{"id":"chatcmpl-0123456789abcdefghijklmnopqrstuv","model":"gpt-4o","seed":4111111111111111,"empty":{},"user":"ana@example.com","messages":[{"role":"user","content":"ana@example.com"}]}', 'application/json');
        foreach (['"id":"chatcmpl-0123456789abcdefghijklmnopqrstuv"', '"seed":4111111111111111', '"empty":{}', '"user":"[redacted:email]"', '"content":"[redacted:email]"', '"role":"user"'] as $want) {
            $this->assertStringContainsString($want, $body);
        }
    }

    public function testAnEmailUnderAKeptNameIsMaskedAndEveryOtherIdStays(): void
    {
        $body = json_decode(Mask::body('{"id":"chat:ana@example.com","messages":[{"role":"user","name":"ana@example.com","content":"hi"},{"role":"tool","tool_call_id":"call_0123456789abcdefghijklmnopqrstuv","name":"lookup","content":"ok"}]}', 'application/json'), true);
        $this->assertSame('chat:[redacted:email]', $body['id']);
        $this->assertSame(['[redacted:email]', 'lookup'], array_column($body['messages'], 'name'));
        $this->assertSame('call_0123456789abcdefghijklmnopqrstuv', $body['messages'][1]['tool_call_id']);
    }

    public function testAnImageOrASoundSentInlineLeavesAsItsSize(): void
    {
        $image = str_repeat('iVBORw0KGgo', 400);
        $body = Mask::body('{"messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,' . $image . '"}}]}],"contents":[{"parts":[{"inlineData":{"mimeType":"audio/wav","data":"' . $image . '"}}]}],"note":{"data":"' . $image . '"}}', 'application/json');
        $this->assertStringNotContainsString('iVBORw0KGgo', $body);
        $this->assertSame(3, substr_count($body, '"[inline 3 KB]"'));
    }

    public function testIdsLeaveAsTheDigestsEveryRuntimeMakes(): void
    {
        $fixture = json_decode((string) file_get_contents(__DIR__ . '/../../../test/fixtures/ids.json'), true);
        foreach ($fixture['ids'] as $case) {
            $this->assertSame($case['digest'], RawTurn::digest($fixture['key'], $case['kind'], $case['id']), $case['id']);
        }
    }

    public function testAnEventStreamIsMaskedEventByEvent(): void
    {
        $stream = Mask::body("event: delta\ndata: {\"text\":\"ana@example.com\"}\n\ndata: [DONE]\n\n", 'text/event-stream');
        $this->assertSame("event: delta\ndata: {\"text\":\"[redacted:email]\"}\n\ndata: [DONE]\n\n", $stream);
    }

    public function testNdjsonIsMaskedLineByLine(): void
    {
        $lines = Mask::body("{\"a\":\"ana@example.com\"}\n{\"b\":1}", 'application/x-ndjson');
        $this->assertSame("{\"a\":\"[redacted:email]\"}\n{\"b\":1}", $lines);
    }

    public function testAnythingElseIsMaskedAsText(): void
    {
        $this->assertSame('write to [redacted:email]', Mask::body('write to ana@example.com', 'text/plain'));
    }

    public function testATextTooHardToReadIsMaskedWhole(): void
    {
        ini_set('pcre.backtrack_limit', '10');
        ini_set('pcre.jit', '0');
        try {
            $this->assertSame('[redacted:unreadable]', Mask::scrub(str_repeat('abcdefgh ', 50) . 'ana@example.com'));
        } finally {
            ini_restore('pcre.backtrack_limit');
            ini_restore('pcre.jit');
        }
    }

    public function testABodyTooHeavyToDecodeInTheMemoryLeftIsMaskedWholeAndNothingIsExhausted(): void
    {
        $limit = ini_get('memory_limit');
        $heavy = '[' . implode(',', array_fill(0, 1_300_000, '{}')) . ']';
        ini_set('memory_limit', (string) (memory_get_usage(true) + (80 << 20)));
        try {
            $this->assertSame('"[redacted:unreadable]"', Mask::body($heavy, 'application/json'));
        } finally {
            ini_set('memory_limit', $limit);
        }
    }

    public function testALargeBodyThatFitsIsStillMaskedValueByValue(): void
    {
        $large = '[' . implode(',', array_fill(0, 200_000, '"ab"')) . ',"ana@example.com"]';
        $limit = ini_get('memory_limit');
        ini_set('memory_limit', (string) (memory_get_usage(true) + (80 << 20)));
        try {
            $masked = Mask::body($large, 'application/json');
        } finally {
            ini_set('memory_limit', $limit);
        }
        $this->assertStringEndsWith(',"[redacted:email]"]', $masked);
    }
}
