<?php

declare(strict_types=1);

namespace Cortad;

/**
 * What a JSON body costs to decode, against what the process has left. Decoding is the one step whose
 * memory is not the body's size: a 4 MiB array of empty objects needs well over 100 MiB.
 *
 * @internal
 */
final class Memory
{
    /** Bodies this small decode within any limit an app can run on. */
    private const FREE_BELOW = 64 << 10;

    /** Bytes a decoded value takes, measured on arrays of strings, numbers, objects and keys, per comma and per object. */
    private const PER_COMMA = 80;
    private const PER_OBJECT = 480;

    /** The margin on that estimate, against allocator chunks and the copy a mask makes. */
    private const MARGIN = 1.25;

    /** True when a JSON text can be decoded, masked and written again within memory_limit. */
    public static function decodes(string $json): bool
    {
        $size = strlen($json);
        if ($size < self::FREE_BELOW) {
            return true;
        }
        $estimate = $size + self::PER_COMMA * substr_count($json, ',') + self::PER_OBJECT * substr_count($json, '{');

        return $estimate * self::MARGIN <= self::left();
    }

    private static function left(): float
    {
        $limit = trim((string) ini_get('memory_limit'));
        if ($limit === '' || $limit === '-1') {
            return INF;
        }
        $bytes = (float) $limit * match (strtolower(substr($limit, -1))) {
            'k' => 1 << 10,
            'm' => 1 << 20,
            'g' => 1 << 30,
            default => 1,
        };

        return $bytes - memory_get_usage(true);
    }
}
