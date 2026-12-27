# Cortad for Ruby

Cortad Deming judges every conversation your AI has in production. This gem sends it each turn: the
request your app served, every model call made while answering, the requests made on the way, who asked
and what they received.

```ruby
gem "cortad", require: "cortad/auto"
```

In Rails that Gemfile line is the whole setup: Bundler requires it and a Railtie puts the middleware first
in the stack. Any other app requires it once, before or after its framework's own requires:

```ruby
require "cortad/auto"
```

Every app `Rack::Builder` builds is wrapped once: Sinatra, and whatever a `config.ru` runs. Model clients
need no line of their own:

| Client | Line |
|---|---|
| anthropic (the official gem) | none |
| openai (the official gem) | none |
| ruby-openai | none |
| ruby_llm | none |
| Faraday on its default adapter | none |
| `Net::HTTP` called by hand | none |
| Clients with an HTTP stack of their own (httpx, Excon, http.rb, Typhoeus) | not watched |

Nothing is kept or sent until `CORTAD_API_KEY` is set. A user Warden (so Devise) has loaded for the request
is its person with no line. Where your app knows who signed in some other way, one line after
authentication names them, with plain traits Deming groups people by:

```ruby
Cortad.identify(current_user.id, plan: current_user.plan)
```

The traits may also be given as a hash. Each is a plain value of up to 1,024 characters, masked with every
other string whatever it is called; a number JSON cannot hold (`NaN`, `Infinity`) is left out, and the 10,000
people identified last are kept. `Cortad.conversation(chat.id)` names the conversation where the request does
not. Both belong to the turn that is open; outside one, `identify` still lays its traits on that person's
later turns.

`CORTAD_MASK=health` masks the identifiers a health conversation carries as well ([SECURITY.md](../SECURITY.md)
lists them).

`Cortad.hide(patient.full_name)` is for words your app knows, such as the patient's own name. Masks these
words anywhere in the current request's turn, at most 100 phrases of 200 characters each. Outside a request it
does nothing and warns once; mask the text yourself before the call. The words never leave the app.

Behind a gateway of your own that sets the signed-in person in a header, name that header in
`CORTAD_USER_HEADER`. That is safe only when all three of these hold; otherwise a client can name any person
it likes:

- the gateway overwrites the header on every request and never appends to it;
- the gateway strips any copy a client sends, including spellings with underscores, or your app server
  drops headers with underscores. Rack reads `X-User-Id` and `X_User_Id` as the same `HTTP_X_USER_ID`, so
  Cortad cannot tell them apart;
- the app cannot be reached except through the gateway.

Your web server joins a header sent more than once into one value with commas, so Cortad cannot tell a
value with a comma in it from two values. Such a turn names no one and stays anonymous; use an
identifier without commas.

Nothing else a request carries names a person, and a turn with no person is anonymous.

## What it does to your app

Nothing it can see. `Net::HTTP#request` and `Net::HTTPResponse#read_body` are prepended, so each request
goes through your own `Net::HTTP` exactly once, as it was given; the body your code reads is the provider's,
byte for byte, and only what your code reads is kept. The response body your Rack app returns is wrapped so
what the person received (text, JSON and event streams only) is kept and the turn ends when the server closes
it: the wrapper answers `each`, `call`, `to_ary` and `to_path` as the body it wraps does, and always `close`;
`each` without a block gives the enumerator the body would, and what a Rack 3 stream is told by `write`, `<<`,
`print`, `printf` and `puts` is kept. A body closed before it was written to its end marks the turn aborted.
A body the server never closes sends nothing, and the bytes it held go back to the 64 MiB the process keeps
when it is collected. A JSON request body of up to
256 KiB is kept as the app reads it, for the ids it may carry, and is never sent; `rack.input` is wrapped to
offer exactly what the input it wraps offers, so a Rack 3 input still cannot rewind.

The turn lives in fiber storage, so threads and fibers a request starts belong to it. A fault inside Cortad
stops that part watching and says so once; your request goes on: that holds for starting (`require
"cortad/auto"` when only part of Rack is loaded), reading who asked, the body and input wrappers, the
sender and `identify`, each with a test that breaks it (twelve in all). What a stranger puts in a request (a token whose
subject is `1e999`, a cookie that is not text) is read as nothing and never turns watching off. A turn
closed while a model call is still open is sent 30 seconds later, from one thread shared by all such turns. Turns are masked with the patterns of the
npm package, gzipped, signed and sent from a thread of their own, in batches, after about a second of
quiet, and no request waits for them. The thread starts again in a forked child, which sends only what it
made itself. At exit, what still waits is sent for up to two seconds; a program with nothing waiting exits
at once. Cortad's own requests are never watched.

Added to each path under Ruby 4.0.10 (`rake budget`), measured against the same work done
with Cortad not loaded, the least of three pairs. The outbound paths run over `Net::HTTP` on an in-memory
connection, so the network's own noise is out of the figure. The last row is a whole request that calls a
model, served through the middleware with its body iterated and closed, with the sender thread masking,
encoding, compressing, signing and posting the turns to a sink in another process, so the work Cortad does
off the request's path is counted too:

| Path | Added | Bare |
|---|---|---|
| A request served through the middleware that calls no model | 1.6 us | 0.28 us |
| An outbound request outside any turn | 0.6 us | 14.8 us |
| An outbound request kept as a step of a turn | 2.6 us | 14.8 us |
| A model call, keeping its request and response | 12.8 us | 17.9 us |
| A whole request that calls a model, to its delivery at Cortad | 50.4 us | 18.2 us |

Masking runs in Ruby under the global lock. A 4 MiB body (the most one call keeps) takes 0.74 s to mask on the
sender's thread, and a thread of the app that sleeps for a millisecond can wait up to 110 ms behind it: the
length of the interpreter's time slice. Text made of private key markers masks in the time any other text
does. Each budget in `test/budget_test.rb` is about four times what this machine measures.

## Tested

Each SDK called inside one served request, whole and then streamed, and read back by `js/raw.mjs`: one turn
with both calls, the model, the person's question, the answer, the person and the conversation. Served
through Rack on WEBrick and through Sinatra:

| Gem | Version |
|---|---|
| anthropic | 2.18.0 |
| openai | 1.8.1 |
| ruby-openai | 8.3.0 |
| ruby_llm | 2.2.3 |
| sinatra | 4.2.2 |
| rack, rackup, webrick | 3.2.9, 2.3.1, 1.9.2 |

A Rails 8.1.4.1 app whose code never names Cortad, with the Gemfile line alone, calling ruby-openai. The unit
tests cover a turn per request with its calls, steps, person, conversation and visit; a call outside a
request; bytes unchanged, compressed and not, with a body given whole or as a stream; a stream cut short and
one read to its end; the app's own exceptions; many requests at once; no key, a late key, a wrong key, a wrong
address and a refused key; masking against `js/pii.mjs`, run through Node on the same strings (every kind of
Unicode space and 3,000 random texts, equal output); the paths of `test/fixtures/paths.json`; batches of fifty
and no more than ten thousand waiting; retries; a forked child; sending at exit; a sink at `http://[::1]`;
that the line may come before or after Rack, or any part of it, is loaded; hostile numbers, tokens and
cookies; and a fault injected at twelve points of the app's path. Run on Ruby 4.0.10, macOS arm64, with
`Net::HTTP` from the standard library (net-http 0.9.1) and with net-http 0.10.0.

Written for Ruby 3.2 and later. CI runs the unit tests on Linux with 3.2, 3.3 and 4.0, and the SDKs and Rails with
3.3 and 4.0. Not shown by a test: Puma, Falcon, `ActionController::Live`, HTTPS endpoints, langchainrb, Hanami and Roda.

```
bundle install
rake test            # unit tests
rake sdk             # each SDK, Rack, Sinatra and Rails
rake budget          # overhead against its budget
```
