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
   (`go/infer.go`): `x-user-id` header, a JSON body's `userId`/`user_id`/`user`, the subject of a bearer
   JWT (decoded, never verified), a session cookie. None of these is verified: a client can send any
   header or body, so each goes with its `user_source`, and `identify` (source `app`) wins over them.
   Node reads first the user its framework already parsed (`req.user`, `req.auth`, `req.session.user`),
   as source `request`; the other runtimes read no framework's user yet. The conversation from a JSON body's
   `conversationId`, `sessionId`, `chatId`, `threadId` (and snake_case), the query, or a path segment
   after `/chats/`, `/conversations/`, `/threads/`, `/sessions/`. The page tag's visit from
   `x-cortad-visit` or the `cortad_visit` cookie. The incoming body is kept (JSON only, 256 KiB) only
   as the app reads it, only for these ids, and is never sent.
5. **What the person received.** The bytes the app writes after the turn's first model call, for
   text, JSON and event streams, up to 128 KiB.
6. **identify.** `identify(userId, traits)` names the person of the current turn (source `app`) and
   lays `traits` (plain values: plan, country, role) on that person's turns as `properties`, each
   call's traits over the ones before. Traits are held for at least the 10,000 people identified last,
   and a call costs the same however many people came before it.
7. **Masking.** Before anything leaves the app: every string of words is masked with the patterns of
   `js/pii.mjs`, in its order, Luhn-checked cards, as `[redacted:<label>]`. JSON bodies are masked
   value by value, leaving the keys in `go/mask.go`'s `keep` untouched; event streams and NDJSON line
   by line; anything else as text. Languages whose regular expressions have lookbehind port the
   patterns exactly. A key in `keep` leaves a string alone, never an object under it; `user` is not
   one, since in a provider's body it is the app's own name for a person.
8. **The person** leaves only as the SHA-256 hex of `cortad:user:<id>`.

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
  "user": "64 hex", "user_source": "app|request|header|body|token|session",
  "conversation": "id", "conversation_source": "app|request",
  "status": 200, "aborted": false, "error": {"name": "", "message": "", "status": 0},
  "visit": "", "release": "", "properties": {"plan": "pro"},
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
- Read a header of the app's beyond those named above, or the provider key, or a query string.
- Add a runtime dependency. Framework integrations depend only on the framework the app already has.
- Block, sleep or do I/O on the app's request path. Parsing, masking and sending happen off it.

## How a runtime is proven

- Unit tests: a turn per request with its calls, steps, person, conversation, visit, status and what
  was received; a call outside a request; bytes unchanged (request and response, compressed and not);
  streaming unchanged; the app's own exceptions unchanged; a stream cut short is marked, one read to
  its end is not; many requests at once; no key, a late key, a wrong key, a wrong address, a refused
  key; masking (the cases in `go/cortad_test.go`'s `TestMasking`); `test/fixtures/paths.json` parity.
- Real SDK tests against `node test/serve.mjs` (it prints its origin; providers at `/openai/v1`,
  `/anthropic`, `/google/`; Cortad at `/api/v1/turns`; `GET /__batches` returns every delivery with
  its raw turns already read by `fromRaw`, as the API reads them). Each SDK, whole and streamed,
  inside one served request: the read turn has both calls, the model, the person's question, the
  answer, the person and the conversation. `go/sdktest` is the model.
- Overhead benchmarks against the same work done bare, with budgets a CI runner holds: an incoming
  request with no model call, an outbound request outside a turn, one kept as a step, a model call.
- A README with the one line, the table of clients and their line where one is needed, what it does
  to the app, the measured overhead and the tested matrix. Nothing claimed that a test does not show.
