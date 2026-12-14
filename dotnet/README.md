# Cortad for .NET

Cortad Deming judges every conversation your AI has in production. This package sends it each turn:
the request your app served, every model call made while answering, the requests made on the way, who
asked and what they received.

```csharp
Cortad.Deming.Start();
```

That is the one line, the first in `Program.cs`. Started later, it still sees every request from then
on. Add the package with `dotnet add package Cortad`; it targets `net8.0` and `net10.0` and installs
nothing else.

Every `HttpClient` in the process is watched, so no model client needs a line of its own:

| Client | Line |
|---|---|
| OpenAI (official .NET SDK, `OpenAI`) | none |
| Microsoft.Extensions.AI over OpenAI | none |
| Anthropic (official C# SDK, `Anthropic`) | none |
| `HttpClient`, and clients from `IHttpClientFactory` with their own handlers | none |

A client that does not send through `System.Net.Http` is not seen. `Grpc.Net.Client` does send through
it, but gRPC's frames are not text, so a Gemini or Vertex call over gRPC is kept as a step (method,
host, path, status, timing) and not as a model call; a test shows it.

In an ASP.NET Core app, a model call made anywhere in a request's flow (after an `await`, in
`Task.Run`, in parallel with another) belongs to that request: one turn per request. A model call made
outside any request is a turn of its own. No middleware is added and nothing is registered with your
host.

Nothing is kept or sent until `CORTAD_API_KEY` is set. The user ASP.NET Core authentication signed in
(`HttpContext.User`, by its `NameIdentifier` or `sub` claim) is the request's person with no line. Its
name is not read, since under cookie auth that is often a display name two people can share. Where your
app knows who signed in some other way, one line after authentication names them, with plain traits
Deming groups people by:

```csharp
Cortad.Deming.Identify(user.Id, new Dictionary<string, object?> { ["plan"] = user.Plan });
```

`Cortad.Deming.Conversation(id)` names the conversation where the request does not. Behind a gateway
of your own that sets the signed-in person in a header, name that header in `CORTAD_USER_HEADER`. That
is safe only when all three of these hold; otherwise a client can name any person it likes:

- the gateway overwrites the header on every request and never appends to it;
- the gateway strips any copy a client sends, including spellings with underscores (`X_User_Id` for
  `X-User-Id`), or your server drops headers with underscores;
- the app cannot be reached except through the gateway.

Nothing else a request carries names a person, and a turn with no person is anonymous.

`CORTAD_MASK=health` masks the identifiers a health conversation carries as well, each labelled by its
HIPAA Safe Harbor category ([SECURITY.md](../SECURITY.md) lists them, and what they do not find).

`Cortad.Deming.Hide(patient.FullName)` masks words your app knows, such as the patient's own name,
as `[redacted:hidden]`. It masks these words anywhere in the current request's turn, at most 100
phrases of 200 characters each. Outside a request it does nothing and warns once; mask the text
yourself before the call. It applies when the turn is sent, so it can be called anywhere in the
request, after the model call too, and it reaches the model calls made on a WebSocket the request
became. A word a streamed answer splits across two events is not found. The words themselves are
never sent.

A program that exits straight after its last turn awaits `Cortad.Deming.FlushAsync()` first; a server
never needs it. It sends at once, without waiting out the second of quiet, and returns when the turns
have gone or the token is done. During an outage it goes on through the retries (1, 2, 4 and 8
seconds, five attempts), so pass a token with the time you can spare.

## What it does to your app

Nothing it can see.

- A request goes through your own handlers and the framework's exactly once, as you built it. Cortad
  adds no header: .NET adds a `traceparent` header to a request only when it starts an `Activity` for
  it, and the `System.Net.Http.HttpRequestOut.Start` and `Stop` events exist only with one, so Cortad
  listens to the framework's `System.Net.Http.Request` and `Response` events instead. A test shows the
  provider receives the same headers and the same bytes with and without Cortad, and that the activity
  events would have added the header.
- For a model call (a `POST` whose path ends as a model API's does), the request content is handed on
  inside a wrapper that serializes through the original, with its headers copied and its length
  unchanged, and shows each byte to Cortad as it is written to the connection. Nothing is buffered or
  read ahead, so it holds for a content that can be read once. While the call is in flight,
  `request.Content` is Cortad's wrapper, and `response.Content` is a wrapper too: it copies every
  header and gives the app each byte from the original as the app asks, so a stream of events reaches
  the app chunk by chunk. Requests that are not model calls are never touched; they are kept as a
  step: method, host, path without query, status and timing.
- ASP.NET Core's hosting events open and close a turn per request on the thread that goes on to run
  your handler, so the turn travels with the request's async flow. A request that becomes a WebSocket,
  over HTTP/1.1 or HTTP/2, ends as a turn there: each model call made on the socket is a turn of its
  own and is sent when it finishes, not when the socket closes. What the person received is kept by
  giving the request a response body feature that passes every member to the server's own, so
  streaming, `Flush`, `StartAsync`, `SendFileAsync`, `CompleteAsync`, `BodyWriter` and unbuffered
  responses behave as before. A JSON request body is read through a stream that passes every read on,
  only for the ids it carries, and is never sent. When the request ends Cortad copies the headers the
  ids come from; the body is read for them later, on Cortad's thread, never on the request's.
- Whatever a caller sends is handled: a lone surrogate escape or bytes that are not UTF-8 in a body,
  an id or a token are read as U+FFFD, JSON nested a thousand levels deep is masked, and text that is
  mostly key headers is scanned in linear time. A fault in encoding or signing drops that batch,
  stops sending with one warning, and never ends the process. Tests send each of these through an app.
- The signed batch is never followed to another host: a redirect from Cortad's address drops it.
- A compressed response body, and a file sent with `SendFileAsync`, are not kept as what the person
  received.
- A fault inside Cortad stops that part watching and says so once on stderr; your request goes on.
  Turns are masked, gzipped, signed and sent from a thread of Cortad's own, in batches, and no request
  waits for them.
- Cortad reads the framework's event payloads by name with reflection, so a trimmed or Native AOT app
  is not covered.

## Overhead

Added to each request, measured against the same work done without Cortad
(`CORTAD_BUDGETS=1 dotnet test test/Cortad.Tests -c Release --filter FullyQualifiedName~Budgets`;
median of five runs). The first column is Cortad's own work with no network or server in the way. The
second is the whole round trip through a real server and connection, which includes the framework's
cost of writing its events and about 1 us of loopback noise (the round trips here vary by up to a microsecond from run to run).

| Path | Cortad's own work | Round trip |
|---|---|---|
| A request served that calls no model | 0.68 us | 1.1 us |
| The end of a request that called a model | 0.95 us | not measured |
| An outbound request outside any request | 0.05 us | 0.55 us |
| An outbound request kept as a step of a turn | 0.55 us | 1.0 us |
| A model call, keeping its request and response | 2.0 us | 2.3 us |

The end of a request that called a model copies the headers its ids come from and hands the turn
on. Reading the ids out of the request's JSON body, encoding, masking, signing and sending happen on
Cortad's own thread.

## Tested

On the .NET 11 runtime (`dotnet test test/Cortad.Tests`, `dotnet test test/Cortad.SdkTests`); the
library is built for `net8.0` and `net10.0`, and the tests run its `net10.0` build.

- OpenAI 2.15.0, Microsoft.Extensions.AI.OpenAI 11.1.0 and Anthropic 13.18.0, each whole and streamed
  inside one request a minimal ASP.NET Core app serves, read as Cortad's API reads them; plain
  `HttpClient` and an `IHttpClientFactory` client with its own handler the same way.
- Kestrel over HTTP/1.1 and HTTP/2, and a WebSocket chat over each: every message's model call is its
  own turn, sent while the socket is open.
- Request contents `StringContent`, `ByteArrayContent`, `JsonContent`, a stream that can be read once
  and `ReadOnlyMemoryContent`, plain and compressed responses, an automatic decompression handler: the
  provider and the app receive the same bytes and headers with and without Cortad.
- A stream reaches the app, and the person, chunk by chunk; a stream closed early is marked, one read
  to its end is not.
- Nine ways of answering a request, four ways of reading its body: the same as without Cortad.
- Fifty requests at once, each its own turn; an unhandled exception; a client that leaves; a call
  that fails.
- No key, a late key, a wrong key, a wrong address, a refused key, an outage that is retried: five
  attempts after 1, 2, 4 and 8 seconds, 429 retried and other 4xx dropped, a redirect not followed.
- The limits: 10,000 turns waiting with the oldest dropped and counted, batches split under 8 MiB,
  64 MiB held in all, and a call left open outside any request sent once it has been quiet.
- Hostile input: lone surrogate escapes, bytes that are not UTF-8, JSON nested to 5,000 levels,
  4 MiB of key headers, a key with a line break in it.
- Masking, the cases of `js/pii.mjs` including the spaces JavaScript's `\s` matches, and
  `test/fixtures/paths.json`. Every text, key, body and hidden case in `test/fixtures/health.json`
  gives what JS gives, and so do 3,000 random texts run through `js/health.mjs`.
- A console program on a runtime with no ASP.NET Core: the package asks for no framework, and the
  program is watched.
