<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\Cortad;
use Cortad\Tests\Support\Served;
use Cortad\Tests\Support\Sink;
use Cortad\Tests\Support\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;

/** Naming a person is a line in the app's own code, so it never throws into it, key or no key. */
final class IdentifyTest extends TestCase
{
    /** @return iterable<string, array{mixed}> */
    public static function ids(): iterable
    {
        yield 'a guest' => [null];
        yield 'a float' => [1.5];
        yield 'a bool' => [true];
        yield 'an array' => [['id' => 1]];
        yield 'an object' => [new \stdClass()];
        yield 'an empty string' => [''];
        yield 'a very long one' => [str_repeat('x', 500)];
    }

    #[DataProvider('ids')]
    public function testAnIdThatNamesNoOneIsLetGoWithoutAThrow(mixed $id): void
    {
        foreach (['on', 'off'] as $state) {
            $state === 'off' && putenv('CORTAD_API_KEY');
            Cortad::identify($id, ['plan' => 'pro']);
            Cortad::conversation($id);
        }
        $this->expectNotToPerformAssertions();
    }

    public function testAStringableIdIsTheStringItSays(): void
    {
        $id = new class implements \Stringable {
            public function __toString(): string
            {
                return 'uuid-7';
            }
        };
        $client = $this->client();
        $turn = Served::request(function () use ($id, $client): void {
            Cortad::identify($id);
            Cortad::conversation(12);
            $this->chat($client, 'hi');
        })['turns'][0];

        $this->assertSame([Sink::digest('user', 'uuid-7'), 'app', Sink::digest('conversation', '12')], [$turn['user'], $turn['user_source'], $turn['conversation']]);
    }

    public function testATraitJsonCannotHoldIsLeftOutAndTheTurnIsStillSent(): void
    {
        $loop = ['kind' => 'loop'];
        $loop['self'] = &$loop;
        $client = $this->client();
        $before = count(Sink::raw());
        $turn = Served::request(function () use ($client, $loop): void {
            Cortad::identify('u1', ['score' => NAN, 'limit' => INF, 'plan' => 'pro', 'loop' => $loop]);
            $this->chat($client, 'hi');
        })['turns'][0];

        $this->assertCount($before + 1, Sink::raw());
        $this->assertSame('pro', $turn['traits']['plan']);
        $this->assertArrayNotHasKey('score', $turn['traits']);
        $this->assertArrayNotHasKey('limit', $turn['traits']);
    }

    /** @return iterable<string, array{list<array<string, mixed>>, array<string, mixed>}> */
    public static function fixture(): iterable
    {
        $cases = json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/test/fixtures/traits.json'), true, 512, JSON_THROW_ON_ERROR);
        // The runtime has no properties of its own, so the cases that give some are Node's and Python's.
        foreach ($cases as $case) {
            if (!isset($case['properties'])) {
                yield $case['case'] => [$case['identify'], $case['traits']];
            }
        }
    }

    /**
     * @param list<array<string, mixed>> $calls
     * @param array<string, mixed> $traits
     */
    #[DataProvider('fixture')]
    public function testEachCaseInTestFixturesTraitsJsonLeavesAsGiven(array $calls, array $traits): void
    {
        $client = $this->client();
        $person = 'fixture-' . bin2hex(random_bytes(8));
        $turn = Served::request(function () use ($client, $calls, $person): void {
            foreach ($calls as $given) {
                Cortad::identify($person, $given);
            }
            $this->chat($client, 'hi');
        })['turns'][0];

        $this->assertEquals($traits, $turn['traits']);
        $this->assertArrayNotHasKey('properties', $turn);
    }
}
