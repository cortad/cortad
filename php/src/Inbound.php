<?php

declare(strict_types=1);

namespace Cortad;

/**
 * What the request being served already carries: the few things Cortad reads to tell who is talking
 * and in which conversation. Of the headers, only these are read: the one CORTAD_USER_HEADER names,
 * Cookie, X-Cortad-Visit, Content-Language, Sec-Fetch-Site, Content-Type and Content-Length.
 *
 * @internal
 */
final class Inbound
{
    /** @param \Closure(): string|null $body the request's body, read only when its ids are wanted */
    private function __construct(
        public readonly string $path,
        public readonly string $query,
        public readonly string $user,
        public readonly string $cookie,
        public readonly string $visit,
        public readonly string $language,
        public readonly string $site,
        private readonly string $contentType,
        private readonly int $contentLength,
        private readonly ?\Closure $body,
    ) {
    }

    /**
     * @param array<string, mixed> $server $_SERVER, or a framework's copy of it
     * @param \Closure(): string|null $body
     */
    public static function fromServer(array $server, ?\Closure $body = null): self
    {
        $text = static fn (string $name): string => is_string($server[$name] ?? null) ? $server[$name] : '';
        $length = $text('CONTENT_LENGTH');
        $header = Settings::userHeader();

        return new self(
            (string) parse_url($text('REQUEST_URI'), PHP_URL_PATH),
            $text('QUERY_STRING'),
            $header === '' ? '' : $text($header),
            $text('HTTP_COOKIE'),
            $text('HTTP_X_CORTAD_VISIT'),
            $text('HTTP_CONTENT_LANGUAGE'),
            $text('HTTP_SEC_FETCH_SITE'),
            $text('CONTENT_TYPE'),
            $length === '' ? -1 : (int) $length,
            $body,
        );
    }

    /** The request body PHP holds, which php://input lets anything read again. */
    public static function phpInput(): string
    {
        return (string) file_get_contents('php://input', false, null, 0, Limits::BODY + 1);
    }

    /** The JSON object the request carried, when it was JSON and small enough to keep. */
    public function json(): array
    {
        if ($this->body === null || !str_contains(strtolower($this->contentType), 'json') || $this->contentLength > Limits::BODY) {
            return [];
        }
        $bytes = ($this->body)();
        $value = strlen($bytes) > Limits::BODY ? null : json_decode($bytes, true, 512, JSON_BIGINT_AS_STRING);

        return is_array($value) && !array_is_list($value) ? $value : [];
    }

    public function cookie(string $name): string
    {
        return preg_match('/(?:\A|;\s*)' . preg_quote($name, '/') . '=([^;]*)/', $this->cookie, $m) ? $m[1] : '';
    }
}
