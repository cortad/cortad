# Cortad for Go

Cortad Deming judges every conversation your AI has in production. This package sends it each turn:
the request your app served, every model call made while answering, the requests made on the way, who
asked and what they received.

```go
import (
	cortad "github.com/cortad/cortad/go"
	_ "github.com/cortad/cortad/go/auto"
)
```

The blank import watches `http.DefaultClient`. A model client that makes its own HTTP client takes
`cortad.Client()`:

| Client | Line |
|---|---|
| openai-go | `openai.NewClient(option.WithHTTPClient(cortad.Client()))` |
| Anthropic | `anthropic.NewClient(option.WithHTTPClient(cortad.Client()))` |
| Gemini (genai) | `genai.NewClient(ctx, &genai.ClientConfig{HTTPClient: cortad.Client()})` |
| go-openai | `cfg.HTTPClient = cortad.Client()` |
| langchaingo | `openai.New(openai.WithHTTPClient(cortad.Client()))` |

Calls made with the request's context (`r.Context()`, gin's `c` or `c.Request.Context()`, echo's
`c.Request().Context()`) are one turn per request. Wrap the server's handler to add who asked, in which
conversation, and what they received:

```go
http.ListenAndServe(addr, cortad.Handler(mux))
```

Nothing is kept or sent until `CORTAD_API_KEY` is set. Where your app knows who signed in, one line
after authentication names them, with plain traits Deming groups people by:

```go
cortad.Identify(r.Context(), user.ID, map[string]any{"plan": user.Plan})
```

`cortad.Conversation(ctx, id)` names the conversation where the request does not.

## What it does to your app

Nothing it can see. Each request goes through your own transport exactly once, as it was given; the
response your code reads is the provider's, byte for byte. `http.DefaultTransport` is never replaced.
The wrapped `ResponseWriter` offers exactly the interfaces of the one it wraps, so streaming, websocket
upgrades and gin's `CloseNotify` behave as before. A fault inside Cortad stops that part watching and
says so once; your request goes on. Turns are masked, gzipped, signed and sent from a goroutine of its
own, in batches, and no request waits for them.

Added to each request on an Apple M4 Pro with Go 1.27.5 (`go test -run TestOverheadBudgets -v`), measured against the
same work done without Cortad:

| Path | Added |
|---|---|
| A request served through `Handler` that calls no model | 148 ns |
| An outbound request outside any request | under 5 ns |
| An outbound request kept as a step of a turn | 66 ns |
| A model call, keeping its request and response | 0.8 us |
| `cortad.Identify` with an id and one trait, inside a turn, a new person each call | 177 ns |

Tested on Go 1.19 and the current release under the race detector, with openai-go, go-openai, the
Anthropic SDK, genai and langchaingo, whole and streamed, over HTTP/1.1 and HTTP/2.
