# Cortad for PHP

Cortad Deming judges every conversation your AI has in production. This package sends it each turn:
the request your app served, every model call made while answering, the requests made on the way, who
asked and what they received.

```
composer require cortad/cortad
```

In Laravel that is all. Package discovery installs a service provider that opens a turn for each
request, watches Laravel's HTTP client and the `openai-php/laravel` client, and sends after the
response. Set `CORTAD_API_KEY` in the environment.

In plain PHP, one line first in the entry script opens the turn for the request, and a client built on
Guzzle takes the middleware on its handler stack:

```php
Cortad\Cortad::start();

$stack = GuzzleHttp\HandlerStack::create();
$stack->push(Cortad\Cortad::guzzle());
```

| Client | Line |
|---|---|
| Laravel HTTP client (`Http::`), Laravel 10.14 and later | none |
| openai-php/laravel 0.22 | none |
| openai-php/client | `->withHttpClient(new GuzzleHttp\Client(['handler' => $stack]))` |
| Any client built on Guzzle 7 | `$stack->push(Cortad\Cortad::guzzle())` |
| openai-php/laravel, other releases | bind your own client with the openai-php/client line |

Nothing is kept or sent until `CORTAD_API_KEY` is set. Under Laravel, the user its guard resolved for the
request is its person with no line. Where your app knows who signed in some other way, one line after
authentication names them, with plain traits Deming groups people by:

```php
Cortad\Cortad::identify($user->id, ['plan' => $user->plan]);
```

`Cortad::conversation($id)` names the conversation where the request does not. An id that is not a
string, an integer or a `Stringable` (a guest's `null`) names no one, and neither call ever throws. In a
queue worker, which serves no request, each model call is a turn of its own: name the person before the
call, and call `Cortad::flush()` after each job. It sends what the job made and forgets who it named.

`CORTAD_MASK=health` masks the identifiers a health conversation carries as well ([SECURITY.md](../SECURITY.md)
lists them).

`Cortad::hide($patient->full_name)` is for words your app knows, such as the patient's own name. Masks these
words anywhere in the current request's turn, at most 100 phrases of 200 characters each. Outside a request it
does nothing and warns once; mask the text yourself before the call. The words never leave the app.

Behind a gateway of your own that sets the signed-in person in a header, name that header in
`CORTAD_USER_HEADER`. That is safe only when all three of these hold; otherwise a client can name any
person it likes:

- the gateway overwrites the header on every request and never appends to it;
- the gateway strips any copy a client sends, including spellings with underscores, or your web server
  drops headers with underscores. PHP reads `X-User-Id` and `X_User_Id` as the same `HTTP_X_USER_ID`,
  so Cortad cannot tell them apart;
- the app cannot be reached except through the gateway.

Your web server joins a header sent more than once into one value with commas, so Cortad cannot tell a
value with a comma in it from two values. Such a turn names no one and stays anonymous; use an
identifier without commas.

Nothing else a request carries names a person, and a turn with no person is anonymous.

## What it does to your app

Nothing it can see. Each request goes through your own Guzzle handler stack exactly once, as it was
given, and the response your code reads is the provider's, byte for byte, compressed or not. A streamed
body is read through a decorator that returns every byte as the stream gave it. A fault inside Cortad
stops that part watching and says so once in the PHP error log; your request goes on. Your own
exceptions are thrown as they were.

Under PHP-FPM, sending never waits on your response: Laravel's `terminate` runs once `Response::send()`
has called `fastcgi_finish_request`, and in plain PHP the sender is registered as the last shutdown
function and calls `fastcgi_finish_request` there, once every other shutdown function has run. A send
waits at most 2 seconds, and a shutdown function that another shutdown function registers while PHP is
shutting down runs after the send.

PHP's other web servers cannot finish a response before the script ends, so there the send runs as the
script ends and the person's request waits for it. Through the built-in server (`php -S`, which `php artisan serve` runs) that
was 0.4 ms longer to a stand-in on the same machine, and 2.03 s when Cortad did not answer at all, the
send's own limit. Run PHP-FPM where that matters. In a worker or a script, a send never runs inside your
code: turns wait in the process, up to 10,000, and go as it ends or at `Cortad::flush()`.

Cortad opens one output buffer when the request opens, below any your app starts later, so your own
`ob_start()` and `ob_get_clean()` take what they started. After the app's first model call it keeps a
copy of what the app writes, up to 128 KiB, and hands each write on as it came, so streaming to the person
is as immediate as before. Where `php.ini` has `output_buffering` on, this buffer takes the place of PHP's
own with its size, so `ob_flush()` reaches the person as it did. The buffer counts in `ob_get_level()`
while the request is open, and a buffer your app opens before `Cortad::start()` sits under it.

Turns are masked, gzipped and signed before they leave the process. A JSON body too large to be read in
the memory the request has left goes as `[redacted:unreadable]` rather than exhausting it. Deliveries go
through the proxy `HTTPS_PROXY` names, as a CONNECT tunnel, unless `NO_PROXY` names Cortad's host; only the
process environment is read. A delivery the API cannot take yet waits in the process and goes again
after 1, 2, 4 and 8 seconds, five attempts in all; a PHP-FPM request ends with its process, so it tries once.

Added to each request (`composer bench`), measured against the same work done
without Cortad:

| Path | Added |
|---|---|
| A request that calls no model: `start`, its output buffer, and its end | 0.87 us |
| An outbound request outside any turn | 0.36 us |
| An outbound request kept as a step of a turn | 2.1 us |
| A model call, keeping its request and response | 8.9 us |
| Each write to the person after the first model call | 0.15 us |

Masking and encoding a turn for the send takes 8.7 us more, after the response.

## Tested

PHP 8.6.0, Guzzle 7.17.4, openai-php/client 0.22.0, openai-php/laravel 0.22.0, Laravel 13.46.0, under a
real php-fpm 8.6.0, the built-in server and the command line, against the stand-in server the other
runtimes use:

- openai-php/client, whole and streamed, in plain PHP.
- Laravel's HTTP client and openai-php/laravel, whole and streamed, in a Laravel app whose files hold no
  Cortad line, found by Laravel's own package discovery.
- A Guzzle client against OpenAI Chat Completions and Responses, Anthropic Messages and Gemini
  `generateContent`, whole and streamed.
- The response finished before the send began; many requests at once, each its own turn; a call made by
  a shutdown function of the app; an uncaught exception; a request that fails after a model call.
- An output buffer the app opens and takes back holds what it wrote; a flushed event reaches the person
  as soon as it does without Cortad, with `output_buffering` off and at 4096.
- A worker making 55 calls is never held up by a send, and what a job named is not the next job's.
- Bytes unchanged both ways, request bodies that cannot be read twice included; compressed answers;
  streams cut short and read to their end; the limits; no key, a late key, a wrong key, a wrong address,
  a refused key; retries and drops; a delivery over TLS, direct and through a CONNECT proxy with its
  credentials, and past `NO_PROXY`.
- Masking against `js/pii.mjs`, 3,000 random texts with every Unicode space JavaScript reads as one, with
  the same result; a body too heavy for the memory left; model paths against `test/fixtures/paths.json`.

The package is written for PHP 8.1 and later. CI runs these tests on 8.1 and 8.5, with Laravel on 8.5 alone.

## Not watched

Requests made with `curl_exec`, `file_get_contents` or Symfony HttpClient, and SDKs built on them, are
not seen. Long-running servers (Octane, Swoole, RoadRunner) have not been tested, and Laravel's queue has
no hook of its own: call `Cortad::flush()` after each job. Where the app's own output buffer is opened
before `Cortad::start()`, Cortad's sits above it.
