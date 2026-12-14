<?php

declare(strict_types=1);

namespace Cortad;

/**
 * Sends the turns of an app's AI to Cortad Deming: each request the app serves that calls a model,
 * every model call made while answering it, the other requests made on the way, and what the person
 * received. Nothing is kept or sent until CORTAD_API_KEY is set, and nothing the app sends or
 * receives is changed.
 */
final class Cortad
{
    public const VERSION = '1.1.0';

    /**
     * Opens a turn for the request being served, sent after its response. Laravel does this by itself.
     */
    public static function start(): void
    {
        $server = $_SERVER;
        Runtime::get()->open(static fn (): Inbound => Inbound::fromServer($server, Inbound::phpInput(...)));
    }

    /** A Guzzle middleware that watches what goes through the stack it is pushed on. */
    public static function guzzle(): callable
    {
        return Watch::middleware();
    }

    /**
     * Names the person the current turn answers, where the request does not carry them as Cortad
     * reads it, and lays traits (plain values such as plan, role or country) on that person's turns
     * from here on. An id that is not a string, an integer or a Stringable (a guest's null) names no one.
     *
     * @param array<string, mixed> $traits
     */
    public static function identify(mixed $userId, mixed $traits = []): void
    {
        Guard::run('naming people', static function () use ($userId, $traits): void {
            $user = self::id($userId);
            if ($user === '') {
                return;
            }
            if (is_array($traits) && $traits !== []) {
                People::keep($user, $traits);
            }
            Runtime::get()->identify($user);
        });
    }

    /**
     * Masks these words anywhere in the current request's turn, at most 100 phrases of 200 characters
     * each. Outside a request it does nothing and warns once; mask the text yourself before the call.
     */
    public static function hide(string|array ...$phrases): void
    {
        Guard::run('hiding words', static fn () => Runtime::get()->hide($phrases));
    }

    /** Names the conversation the current turn belongs to, where the request does not. */
    public static function conversation(mixed $id): void
    {
        Guard::run('naming conversations', static function () use ($id): void {
            if (($id = self::id($id)) !== '') {
                Runtime::get()->conversation($id);
            }
        });
    }

    /**
     * Sends every finished turn now and forgets the person and conversation named outside a request.
     * A request needs nothing of it; a worker that serves many jobs calls it after each.
     */
    public static function flush(): void
    {
        Guard::run('sending', static fn () => Runtime::get()->flush());
    }

    private static function id(mixed $value): string
    {
        $id = is_int($value) || is_string($value) || $value instanceof \Stringable ? (string) $value : '';

        return strlen($id) <= Limits::ID ? $id : '';
    }
}
