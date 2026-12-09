<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Mask;
use PHPUnit\Framework\TestCase;

/** The masker must agree with js/pii.mjs, the one the API applies again on receipt, on every text. */
final class MaskParityTest extends TestCase
{
    private const SPACES = [' ', "\t", "\n", "\x0B", "\r", "\u{A0}", "\u{1680}", "\u{2000}", "\u{2003}", "\u{200A}", "\u{2028}", "\u{2029}", "\u{202F}", "\u{205F}", "\u{3000}", "\u{FEFF}"];

    /** Not spaces to JavaScript, though they look like it. */
    private const NOT_SPACES = ["\u{85}", "\u{180E}", "\u{200B}", "\u{2060}"];

    private const PIECES = [
        'Bearer', 'bearer', 'abcdefghijklmnop', 'abc.def.ghijk', 'postgres://', 'https://', 'user:hunter2@db.local', 'u:p@h', 'ana@example.com',
        '4111 1111 1111 1111', '4111-1111-1111-1111', '123-45-6789', '+44 20 7946 0958', '(415) 555-2671', '192.168.10.4', 'GB82WEST12345698765432',
        'sk-proj-abcdefghijklmnop1234', 'ghp_abcdefghijklmnopqrstuvwxyz0123', 'AKIAIOSFODNN7EXAMPLE', 'xoxb-1234567890-abcdef',
        'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', '-----BEGIN PRIVATE KEY-----', 'MIIEvQ', '-----END PRIVATE KEY-----',
        '0123456789abcdefghijklmnopqrstuvwxyz', 'caf' . "\u{E9}", "\u{1F600}", "\u{4E2D}\u{6587}", 'x', '1', ':', '@', '/', '.', '-',
    ];

    public function testItAgreesWithTheJavaScriptMaskerOnRandomTexts(): void
    {
        $texts = $this->texts(3000);
        $expected = $this->javaScriptMasks($texts);

        $mismatches = [];
        foreach ($texts as $i => $text) {
            if (Mask::scrub($text) !== $expected[$i]) {
                $mismatches[] = json_encode([$text, Mask::scrub($text), $expected[$i]], JSON_UNESCAPED_UNICODE);
            }
        }
        $this->assertSame([], array_slice($mismatches, 0, 5), count($mismatches) . ' of ' . count($texts) . ' texts differ');
    }

    public function testEveryUnicodeSpaceJavaScriptReadsIsOneToThePatternsToo(): void
    {
        $texts = [];
        foreach ([...self::SPACES, ...self::NOT_SPACES] as $space) {
            $texts[] = "Bearer{$space}abcdefghijklmnop";
            $texts[] = "see postgres://user{$space}x:hunter2@db.local/app";
            $texts[] = "card 4111{$space}1111{$space}1111{$space}1111 ok";
        }

        $this->assertSame($this->javaScriptMasks($texts), array_map(Mask::scrub(...), $texts));
    }

    /** @return list<string> */
    private function texts(int $count): array
    {
        mt_srand(20261209);
        $parts = [...self::PIECES, ...self::SPACES, ...self::NOT_SPACES];
        $texts = [];
        for ($i = 0; $i < $count; $i++) {
            $text = '';
            for ($n = mt_rand(2, 9); $n > 0; $n--) {
                $text .= $parts[mt_rand(0, count($parts) - 1)];
            }
            $texts[] = $text;
        }

        return $texts;
    }

    /**
     * @param list<string> $texts
     *
     * @return list<string>
     */
    private function javaScriptMasks(array $texts): array
    {
        $process = proc_open(['node', __DIR__ . '/../Support/scrub.mjs'], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        fwrite($pipes[0], json_encode($texts, JSON_THROW_ON_ERROR));
        fclose($pipes[0]);
        $out = stream_get_contents($pipes[1]);
        $errors = stream_get_contents($pipes[2]);
        $this->assertSame(0, proc_close($process), $errors);

        return json_decode($out, true, 512, JSON_THROW_ON_ERROR);
    }
}
