<?php

declare(strict_types=1);

namespace Cortad;

/**
 * How one turn's strings are masked: Mask's list alone, or with Health's after it, and the words the app
 * hid on the turn. A kept name's value loses emails and hidden words alone; with health on, everything
 * under a key Health::keyed names goes whole, numbers too. With health on or words hidden, object keys
 * are masked as well, each once.
 *
 * @internal
 */
final class Clean
{
    private const MOST_KEYS = 10_000;

    private static ?self $plain = null;

    /** @var array<string, string> */
    private array $keys = [];

    /** @param (\Closure(string): string)|null $hide */
    private function __construct(private readonly bool $health, private readonly ?\Closure $hide)
    {
    }

    public static function plain(): self
    {
        return self::$plain ??= new self(false, null);
    }

    /** @param array<string, true> $hidden */
    public static function for(bool $health, array $hidden): self
    {
        $hide = Health::hidden($hidden);

        return $health || $hide !== null ? new self($health, $hide) : self::plain();
    }

    public function health(): bool
    {
        return $this->health;
    }

    public function scrub(string $text): string
    {
        $out = Mask::scrub($text);
        if ($this->health) {
            $out = Health::mask($out);
        }

        return $this->hide === null ? $out : ($this->hide)($out);
    }

    public function kept(string $text): string
    {
        $out = Mask::emails($text);

        return $this->hide === null ? $out : ($this->hide)($out);
    }

    /** @param \stdClass|array<array-key, mixed> $holder the object the key is in, found under $at */
    public function label(string $key, \stdClass|array $holder, string $at): ?string
    {
        return $this->health ? Health::keyedIn($key, $holder, $at) : null;
    }

    public function masksKeys(): bool
    {
        return $this->health || $this->hide !== null;
    }

    public function key(string $key): string
    {
        if (isset($this->keys[$key])) {
            return $this->keys[$key];
        }
        $out = $this->scrub($key);
        if (count($this->keys) < self::MOST_KEYS) {
            $this->keys[$key] = $out;
        }

        return $out;
    }
}
