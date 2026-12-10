<?php

declare(strict_types=1);

namespace Cortad\Tests\Unit;

use Cortad\ModelPath;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class ModelPathTest extends TestCase
{
    /** @return iterable<string, array{string, string, string, bool}> */
    public static function cases(): iterable
    {
        $cases = json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/test/fixtures/paths.json'), true, 512, JSON_THROW_ON_ERROR);
        foreach ($cases as $case) {
            yield "{$case['method']} {$case['host']}{$case['path']}" => [$case['method'], $case['path'], $case['host'], $case['api'] !== null];
        }
    }

    #[DataProvider('cases')]
    public function testPathsAreDecidedAsNodeDecidesThem(string $method, string $path, string $host, bool $isModel): void
    {
        $this->assertSame($isModel, ModelPath::matches($method, $path, $host));
    }

    /** @return iterable<string, array{string, string, bool}> */
    public static function bodies(): iterable
    {
        $cases = json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/test/fixtures/bodies.json'), true, 512, JSON_THROW_ON_ERROR);
        foreach ($cases as $i => $case) {
            yield "{$i} {$case['path']}" => [$case['path'], $case['body'], $case['model']];
        }
    }

    #[DataProvider('bodies')]
    public function testBodiesAreReadAsNodeReadsThem(string $path, string $body, bool $isModel): void
    {
        $this->assertSame($isModel, ModelPath::body($path, $body));
    }
}
