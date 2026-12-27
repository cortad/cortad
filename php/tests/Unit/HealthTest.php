<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Clean;
use Cortad\Cortad;
use Cortad\Health;
use Cortad\Mask;
use Cortad\Runtime;
use Cortad\Tests\Support\Served;
use Cortad\Tests\Support\TestCase;

/** CORTAD_MASK=health and Cortad::hide give what test/fixtures/health.json says every runtime gives. */
final class HealthTest extends TestCase
{
    protected function tearDown(): void
    {
        putenv('CORTAD_MASK');
        parent::tearDown();
    }

    public function testHealthMaskingAndHiddenWordsGiveTheFixture(): void
    {
        $json = (string) file_get_contents(__DIR__ . '/../../../test/fixtures/health.json');
        $fixture = json_decode($json, true);
        // An array decode writes {} back as [], and an empty list is no tool's input.
        $sent = json_decode($json, false);
        $health = Clean::for(true, []);
        foreach ($fixture['texts'] as $case) {
            $this->assertSame($case['masked'], $health->scrub($case['text']), $case['text']);
        }
        foreach ($fixture['keys'] as $case) {
            $this->assertSame($case['label'], Health::keyed($case['key']), $case['key']);
        }
        foreach ($fixture['bodies'] as $i => $case) {
            $body = (string) json_encode($sent->bodies[$i]->body);
            $this->assertSame($case['masked'], json_decode(Mask::body($body, 'application/json', $health), true));
        }
        foreach ($fixture['hidden'] as $case) {
            $this->assertSame($case['masked'], Clean::for(false, self::hidden($case['words']))->scrub($case['text']), $case['text']);
        }
        foreach ($fixture['hiddenBodies'] as $i => $case) {
            $body = (string) json_encode($sent->hiddenBodies[$i]->body);
            $this->assertSame($case['masked'], json_decode(Mask::body($body, 'application/json', Clean::for(false, self::hidden($case['words']))), true));
        }
    }

    /**
     * @param array<mixed> $phrases
     * @return array<string, true>
     */
    private static function hidden(array $phrases): array
    {
        $words = [];
        Health::hide($words, $phrases);

        return $words;
    }

    public function testWithHealthOnEverythingUnderAKeyThatNamesAPersonGoesWholeAndOtherKeptNamesStay(): void
    {
        $body = '{"messages":[{"role":"user","name":"Jane","content":"Hi, my name is Jane Doe."},'
            . '{"type":"tool_use","name":"lookup_patient","input":{"patient":{"name":"Jane Doe","id":"p-7"},"mrn":12345678,'
            . '"address":{"type":"home","street":"12 Main St","lines":["Flat 2",4]},"reason":"refill for Jane"}}]}';
        $out = json_decode(Mask::body($body, 'application/json', Clean::for(true, self::hidden(['Jane Doe']))), true);

        $this->assertSame(['role' => 'user', 'name' => '[redacted:name]', 'content' => 'Hi, my name is [redacted:name].'], $out['messages'][0]);
        $this->assertSame('lookup_patient', $out['messages'][1]['name']);
        $this->assertSame([
            'patient' => ['name' => '[redacted:name]', 'id' => '[redacted:name]'], 'mrn' => '[redacted:mrn]',
            'address' => ['type' => '[redacted:address]', 'street' => '[redacted:address]', 'lines' => ['[redacted:address]', '[redacted:address]']],
            'reason' => 'refill for [redacted:hidden]',
        ], $out['messages'][1]['input']);
        $this->assertSame('{"content":"my name is Jane Doe","patient_name":"Jane"}', Mask::body('{"content":"my name is Jane Doe","patient_name":"Jane"}', 'application/json'));
    }

    public function testHealthMaskingStaysLinearOnHostileText(): void
    {
        $health = Clean::for(true, []);
        $run = 64 << 10;
        $spaces = str_repeat(' ', $run);
        $hostile = [
            "Hi{$spaces}1", "zip{$spaces}x", "Member{$spaces}x", "aged{$spaces}x", "my name is{$spaces}1", 'www.' . str_repeat('.', $run),
            "Fax{$spaces}1", 'Phone:' . str_repeat('1 ', $run >> 1), 'data:image/png;base64,' . str_repeat('A', $run), str_repeat('a:', $run >> 1),
            str_repeat('Cook ', intdiv($run, 5)), '{"patient":' . str_repeat('[', $run), '{"patient":"' . str_repeat('\\', $run),
            str_repeat('"zip":', intdiv($run, 6)), 'lives in ' . str_repeat('Ab ', intdiv($run, 3)),
        ];
        foreach ($hostile as $text) {
            $started = hrtime(true);
            $health->scrub($text);
            $this->assertLessThan(2e9, hrtime(true) - $started, substr($text, 0, 12));
        }
    }

    public function testATurnLeavesMarkedForHealthAndItsHiddenWordsNeverLeave(): void
    {
        putenv('CORTAD_MASK=health');
        Runtime::reset();
        $client = $this->client();
        $turn = Served::request(function () use ($client): void {
            Cortad::identify('patient-7', ['first_name' => 'Ana', 'plan' => 'care']);
            Cortad::hide('Ana Ruiz', ['  '], ['Okafor']);
            $this->chat($client, 'Hi, my name is Ana Ruiz. Ruiz and Dr. Okafor know.');
        })['turns'][0];

        $this->assertSame('health', $turn['mask']);
        $this->assertSame(['first_name' => '[redacted:name]', 'plan' => 'care'], $turn['properties']);
        $this->assertDoesNotMatchRegularExpression('/Ruiz|Okafor|\bAna\b/', (string) json_encode($turn));
    }

    public function testHideWarnsOnceOutsideARequestAndOncePastItsLimitsAndMasksThePhrasesItHolds(): void
    {
        $log = (string) tempnam(sys_get_temp_dir(), 'cortad-log');
        ini_set('error_log', $log);
        try {
            Cortad::hide('Ana Ruiz');
            Cortad::hide('Ana Ruiz');
            $names = array_map(static fn (int $i): string => 'Patient' . chr(65 + $i % 26) . chr(65 + intdiv($i, 26)), range(0, 104));
            $client = $this->client();
            $turn = Served::request(function () use ($client, $names): void {
                Cortad::hide($names);
                Cortad::hide(str_repeat('x', 201));
                $this->chat($client, implode(' ', $names));
            })['turns'][0];
            Cortad::hide('Ana Ruiz');
            $said = (string) file_get_contents($log);
        } finally {
            ini_restore('error_log');
            unlink($log);
        }

        $this->assertSame(1, substr_count($said, 'cortad: hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.'), $said);
        $this->assertSame(1, substr_count($said, 'cortad: hide holds at most 100 phrases of 200 characters; the rest are not masked.'), $said);
        $this->assertSame(100, substr_count($turn['calls'][0]['sent'], '[redacted:hidden]'));
    }

    public function testAPhraseThatIsNotUtf8IsReadAsLatin1AndMasked(): void
    {
        $this->assertSame('[redacted:hidden] called; [redacted:hidden] too.', Clean::for(false, self::hidden(["Jos\xE9 Garc\xEDa"]))->scrub('José García called; García too.'));
    }

    public function testAMisspelledOptInTurnsHealthOnAndAnEmptyOneLeavesItOff(): void
    {
        putenv('CORTAD_MASK= Helth ');
        $this->assertTrue(\Cortad\Settings::health());
        putenv('CORTAD_MASK=');
        $this->assertFalse(\Cortad\Settings::health());
    }
}
