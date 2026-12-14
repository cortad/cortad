# Cortad runtimes: the contract every language keeps

Node (`js/`) and Python (`python/`) read each model call into a turn inside the app. Every other
language keeps a thinner runtime: it watches the app's HTTP traffic, keeps each model call's bytes as
they crossed the network, masks them, and sends them as a **raw turn**. Cortad's API reads raw turns
with the npm package's own reader (`js/raw.mjs`, `fromRaw`), so every provider is parsed in one place
and every language reads alike. `go/` is the reference implementation: read all of it before writing
another.

## What a runtime does

1. **Turns.** One turn per incoming request the app serves. Model calls made while serving it (and
   the other outbound requests, as steps) belong to it. A model call made outside any request is a
   turn of its own. A request that made no model call is let go, never sent.
2. **Model calls.** A `POST` whose path ends as a model API's does (`go/match.go`; the cases every
   runtime must agree on are `test/fixtures/paths.json`). Keep the request body and the response body
   as the app sent and received them, up to 4 MiB each and 64 MiB held in the process, plus status,
   content type, start, first byte and end. Compressed responses are decoded before sending. A call
   whose request body no model API reads (`go/match.go`'s `modelBody`: a JSON object with what a
   provider is asked, and on a path ending `/messages`, Anthropic's `messages` and `max_tokens`; the
   cases are `test/fixtures/bodies.json`) is a step, its body never sent, and a turn left with no
   model call is not sent. A turn is encoded once: a retried batch sends what it encoded the first time.
3. **Steps.** Any other outbound request made while a turn is open: method, host, path without query
   (masked, as a call's is), status, start, end. Never a body, a header or a query string.
4. **Who and which conversation.** Read when the request ends, from what it already carries
   (`go/infer.go`).
   - **The person**, in this order: `identify` (source `app`); the user the app's own server-side
     auth already verified and loaded, where the runtime can read it without a lookup of its own
     (source `request`); the header the app names in `CORTAD_USER_HEADER`, for an app whose own
     gateway sets it (source `header`). Nothing else a client sends names a person: no header the app
     has not named, no body field, no token, no cookie. A turn with no person is anonymous and goes
     without `user`.
   - **The verified user** is Node's `req.user`, `req.auth` and `req.session.user`, an API Gateway
     authorizer's for a Lambda, and Socket.IO's `socket.data.user`; Python's Django `request.user`
     once the app has read it, the ASGI scope's `user` (Starlette, FastAPI) and Flask-Login's; Ruby's
     Warden user once the app has loaded it; PHP's Laravel guard user once resolved; .NET's
     authenticated `HttpContext.User`; Java's servlet user principal, which inside Spring Security's
     filter chain is the one it authenticated. Go reads none: it has no request user of its own.
   - **The header.** `CORTAD_USER_HEADER` is a header name of letters, digits and dashes, at most 64;
     anything else is ignored with one warning. It is safe only when all three of these hold, and
     every README says so next to the setting; otherwise a client can name any person it likes:
     - the gateway overwrites the header on every request and never appends to it;
     - the gateway strips any copy a client sends, including spellings with underscores (`X_User_Id`
       for `X-User-Id`, which PHP, WSGI and Rack read as the same `HTTP_X_USER_ID`), or the app server
       drops headers with underscores;
     - the app cannot be reached except through the gateway.
   - **The conversation** from a JSON body's `conversationId`, `sessionId`, `chatId`, `threadId` (and
     snake_case), the query, or a path segment after `/chats/`, `/conversations/`, `/threads/`,
     `/sessions/`.
   - **The visit** of the page tag from `x-cortad-visit`, else a `Content-Language` entry, else the
     `cortad_visit` cookie up to its first dot. `Content-Language` is how the tag reaches the app's
     other hosts: CORS lets it through without a preflight, so no CORS rule changes. The tag sends
     `x-cortad-` and the visit's 32 hex digits in four groups of 8, lower case, a valid BCP 47
     private-use tag: visit `01937c4e-7b3c-7d4e-9f00-123456789abc` is
     `x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc`. A runtime takes only an entry of the
     comma-separated value, spaces trimmed, that is exactly `x-cortad-[0-9a-f]{8}(-[0-9a-f]{8}){3}`,
     rebuilds the visit in its 8-4-4-4-12 form from the 32 digits, and ignores anything else. Any
     site's page can send that header unasked, so a runtime reads it only when the request carries
     `Sec-Fetch-Site` once, as `same-origin` or `same-site`, which the browser sets and page script
     cannot. A request without it falls back to the cookie.
   - **The incoming body** is kept (JSON only, 256 KiB) only as the app reads it, only for these ids,
     and is never sent.
   - **Late calls.** A model call made with a request's context after the response went out joins
     that request's turn, or one of its own for the same person and conversation once the turn has
     gone.
5. **What the person received.** The bytes the app writes after the turn's first model call, for
   text, JSON and event streams, up to 128 KiB.
6. **identify.** `identify(userId, traits)` names the person of the current turn (source `app`) and
   lays `traits` (plain values: plan, country, role) on that person's turns as `properties`, each
   call's traits over the ones before. Traits are held for at least the 10,000 people identified last,
   and a call costs the same however many people came before it.
7. **Masking.** Before anything leaves the app: every string of words is masked with the patterns of
   `js/pii.mjs`, in its order, Luhn-checked cards, as `[redacted:<label>]`. A card candidate that
   fails the Luhn check is not masked as a card. The kinds after `card` are tried at its start, and
   the scan goes on from the first separator inside it, so a number at its start or inside it is still
   found, as in `415-555-0100 1234`, `order 12345 123-45-6789` and `on 05-12-2026 07 92 00 45 66`.
   Spans that overlap are masked as one, under the label of the first. A date written right before a
   number can be masked with it, as in `on 05-12-2026 07 92 00 45 66` -> `on [redacted:phone]`.
   A phone match is kept when it starts with 0
   right after a digit and a "." (the fraction of `0.0123456789`), or is a dd-mm-yyyy date followed by
   an hour and a `:` (as in `05-11-2026 09:15`). JSON bodies are masked
   value by value, the values of the keys in `go/mask.go`'s `keep` for email addresses alone; event
   streams and NDJSON line by line; anything else as text. Languages whose regular expressions have
   lookbehind port the patterns exactly. A key in `keep` covers a string, never an object under it;
   `user` is not one, since in a provider's body it is the app's own name for a person. A string over
   2,048 characters that is a base64 data URL, or base64 under the key `data`, is an image or a sound
   sent inline, and goes as `[inline <n> KB]`, n its decoded size in bytes divided by 1,024, rounded.
   With `CORTAD_MASK=health` (any other non-empty value turns it on too, with one warning:
   `cortad: CORTAD_MASK is set but is not "health", so health masking is on anyway. Set it to health
   to silence this, or unset it to turn masking off.`), every string is then masked with
   `js/health.mjs`'s `HEALTH`, in its order, one pattern at a time: each is `(cue)(value)`, the cue
   kept and the value written `[redacted:<label>]`, the label one of the 18 Safe Harbor categories.
   Before them, in JSON written out as text, the value after a key `keyed(key)` names is written
   `"[redacted:<label>]"`: a string to its closing quote, a number, or an object or a list to its
   matching close, strings inside skipped; a value cut short runs to the end of the text. Empty
   strings, `null`, `true` and `false` stay. In a JSON body, everything under a key `keyed` names
   goes whole, numbers and the keys in `keep` too, and a keyed key under it gives its own label.
   `keyed` names a bare `name` too, so a person's name goes, but a `name` that names a tool, a
   function, an error or a signal stays: one in an object that also holds an object under `input`,
   `parameters`, `args`, `input_schema`, `inputSchema` or `response`, or a string or an object
   under `arguments`, or whose `type` is `function`, `tool`, `tool_use`, `function_call` or
   `tool-call`, or, in a body, an object under `error`, `function` or `signals`. In text, braces
   are counted outside strings to find a name's object, a tool key counts only when the first
   character of its value is `{` (or `"` for `arguments`), and a name that reading misses is
   masked. A `description` beside a `name` keeps nothing. The raw turn carries
   `"mask": "health"`, and `fromRaw` masks it again with the same list. `send-history` masks every
   message with `scrub` and `HEALTH` as well when `CORTAD_MASK` is set. Every runtime must give
   `test/fixtures/health.json`.

   With health on or words hidden, every object key but those in `keep` goes through the same mask
   as the turn's strings. Two keys of one object masked alike are told apart by a count: the second
   is `[redacted:date] 2`, the third `[redacted:date] 3`.
8. **hide.** `hide(...phrases)` holds words on the current turn, in the process only, at most 100,
   each trimmed to 200 characters. Each phrase and each of its words of two characters or more is
   masked as `[redacted:hidden]`, in any case, where no Latin letter or digit stands beside it, in
   every string and key the turn carries (kept names' values too), after the other masks. It works
   with or without `CORTAD_MASK`, and nothing added once the turn has been queued counts: the turn
   queues a copy of its words. While Cortad is on, each of these warns once per process:
   - outside a request: `cortad: hide was called outside a request, so these words are not masked.
     Mask the text yourself before the model call.`
   - after its turn was queued: `cortad: hide was called after the request's turn ended, so these
     words are not masked. Call it before the request ends.`
   - a phrase past the 100th, or one cut at 200 characters: `cortad: hide holds at most 100 phrases
     of 200 characters; the rest are not masked.`
9. **The person and the conversation** leave only as the hex HMAC-SHA256 of `cortad:user:<id>` and
   `cortad:conversation:<id>`, keyed with `CORTAD_API_KEY`. Cortad keeps only the key's SHA-256, so it
   cannot test a guessed id against what arrives. `test/fixtures/ids.json` holds the digests every
   runtime must make.

## The wire

`POST {CORTAD_URL or https://cortad.com}/api/v1/turns`, gzipped JSON, signed:

- `X-Cortad-Key`: the first 15 characters of `CORTAD_API_KEY` (which starts `ct_ing_`)
- `X-Cortad-Timestamp`: milliseconds since the epoch
- `X-Cortad-Nonce`: 16 random bytes, hex
- `X-Cortad-Signature`: `v1=` + hex HMAC-SHA256, keyed with the hex SHA-256 of the key, over
  `v1.<timestamp>.<nonce>.<hex SHA-256 of the gzipped body>`

Body: `{"sdk": "cortad-<lang>/<version>", "release": <commit or null>, "dropped": <n>, "turns": [],
"signals": [], "raw": [<raw turn>...]}`, at most 100 raw turns and 16 MiB unpacked. A raw turn:

```json
{
  "id": "uuid", "start": 0, "end": 0,
  "user": "64 hex", "user_source": "app|request|header",
  "conversation": "64 hex", "conversation_source": "app|request",
  "status": 200, "aborted": false, "error": {"name": "", "message": "", "status": 0},
  "visit": "", "release": "", "properties": {"plan": "pro"}, "mask": "health",
  "delivered": {"type": "text/event-stream", "text": "..."},
  "calls": [{"host": "api.openai.com", "path": "/v1/chat/completions", "status": 200,
             "type": "text/event-stream", "sent": "...", "got": "...",
             "start": 0, "first": 0, "end": 0, "error": null}],
  "steps": [{"kind": "http", "method": "GET", "host": "", "path": "", "status": 200, "start": 0, "end": 0}]
}
```

Times are milliseconds since the epoch. Omit what is empty. `CORTAD_URL` may only be `https` on
`cortad.com` or a subdomain, or `http`/`https` on `localhost`, `127.0.0.1` or `::1`; anything else
turns the runtime off with one warning, as does a key without the `ct_ing_` prefix. A missing key
is looked for again a second later (an app may load its `.env` late). `CORTAD_DISABLED=1` turns it
off. 401 or 403 turns it off with one warning; 429 and 5xx retry with backoff (1, 2, 4, 8 s, at
most 5 attempts); other answers drop the batch. At most 10,000 turns wait; past that the oldest are
dropped and counted in `dropped`. Batches of 50 turns or 8 MiB, sent from a thread, task or process
of the runtime's own, after about a second of quiet, never on a request's path.

## What a runtime never does

- Throw into the app, or change one byte the app sends or receives, or change what a response object
  offers (its type, its interfaces, its streaming). A fault inside the runtime turns that part off
  with one warning and the app's work goes on.
- Replace a global the app or a library may type-check (Go's `http.DefaultTransport` is the lesson:
  Google's own auth library type-asserts it). Wrap where wrapping is invisible.
- Read a header of the app's beyond those named above, or the provider key, or a query string, or
  take a person from anything a client sends unless the app names its header.
- Add a runtime dependency. Framework integrations depend only on the framework the app already has.
- Block, sleep or do I/O on the app's request path. Parsing, masking and sending happen off it.

## How a runtime is proven

- Unit tests: a turn per request with its calls, steps, person, conversation, visit, status and what
  was received; a call outside a request; bytes unchanged (request and response, compressed and not);
  streaming unchanged; the app's own exceptions unchanged; a stream cut short is marked, one read to
  its end is not; many requests at once; no key, a late key, a wrong key, a wrong address, a refused
  key; masking (the cases in `go/cortad_test.go`'s `TestMasking`); `test/fixtures/paths.json` and
  `test/fixtures/ids.json` parity; a header, body, token and cookie that name no one, and the header
  `CORTAD_USER_HEADER` names; model calls over HTTP/2 as well as HTTP/1.1.
- Real SDK tests against `node test/serve.mjs` (it prints its origin; providers at `/openai/v1`,
  `/anthropic`, `/google/`; Cortad at `/api/v1/turns`; `GET /__batches` returns every delivery with
  its raw turns already read by `fromRaw`, as the API reads them). Each SDK, whole and streamed,
  inside one served request: the read turn has both calls, the model, the person's question, the
  answer, the person and the conversation. `go/sdktest` is the model.
- Overhead benchmarks against the same work done bare, with budgets a CI runner holds: an incoming
  request with no model call, an outbound request outside a turn, one kept as a step, a model call.
- A README with the one line, the table of clients and their line where one is needed, what it does
  to the app, the measured overhead and the tested matrix. Nothing claimed that a test does not show.
