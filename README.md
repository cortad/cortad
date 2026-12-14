<p align="center">
  <a href="https://cortad.com"><img src="https://raw.githubusercontent.com/cortad/cortad/main/assets/cortad.png" width="64" height="64" alt="Cortad"></a>
</p>

<h1 align="center">Cortad</h1>

<p align="center">Add Cortad Deming to your AI application.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/cortad"><img src="https://img.shields.io/npm/v/cortad?label=npm&color=0A97D5" alt="npm version"></a>
  <a href="https://pypi.org/project/cortad/"><img src="https://img.shields.io/pypi/v/cortad?label=pypi&color=0A97D5" alt="PyPI version"></a>
  <img src="https://img.shields.io/badge/node-22%2B-0A97D5" alt="Node.js 22 or later">
  <img src="https://img.shields.io/badge/python-3.9%2B-0A97D5" alt="Python 3.9 or later">
  <img src="https://img.shields.io/badge/dependencies-none-0A97D5" alt="No dependencies">
</p>

<p align="center">
  <a href="https://cortad.com/docs">Docs</a> &middot;
  <a href="https://cortad.com/skill.md">Setup</a> &middot;
  <a href="RUNTIMES.md">Runtimes</a> &middot;
  <a href="SECURITY.md">Security</a>
</p>

Cortad v3 has no dependencies. It supports Node.js 22 or later and Python 3.9 or later. On an older Node, `require("cortad")` and `require("cortad/register")` turn Deming off instead of failing.

## Contents

- [Setup](#setup)
- [Commands](#commands): [describe](#describe), [send](#send), [add](#add), [verify](#verify), [remove](#remove), [session replay](#session-replay), [past conversations](#past-conversations)
- [JavaScript](#javascript)
- [Python](#python)
- [Environment variables](#environment-variables)
- [Runtime](#runtime) and [performance](#performance)
- [Identity and authentication](#identity-and-authentication)
- [OpenTelemetry](#opentelemetry)
- [Local files](#local-files)
- [Licence](#licence)

## Setup

Give your coding agent the following page and the setup code from your Cortad account:

```
https://cortad.com/skill.md
```

The agent will follow the setup instructions for this project.

## Commands

### Describe

```sh
npx -y cortad@latest describe <setup code>
```

For Python projects, use `uvx cortad@latest describe <setup code>`.

An algorithm selects the lines in the project's Git-tracked files that describe how its AI works, including model calls and their settings, prompts, tool definitions, evals and rules.

The command writes a local preview to `.cortad/deming.json` and masks values that resemble secrets. Only the setup code is transmitted during this step.

### Send

```sh
npx -y cortad@latest send [--site <domain>]
```

Scans the preview for secrets again and submits it to Cortad. `--site` corrects the product's own website where describe read another.

### Add

```sh
npx -y cortad@latest add [--entry <file>]
```

Installs `cortad`, pinned, with the project's own package manager, in each server that calls a model, and puts one line first in the file that server starts from: `import "cortad/register";`, or `require("cortad/register");` in CommonJS. Where a framework runs the server itself, the line goes in the file it loads at startup:

| Framework | File |
|---|---|
| Next.js | `instrumentation.ts` |
| NestJS | `src/main.ts` |
| SvelteKit | `src/hooks.server.ts` |
| Nuxt | `server/plugins/cortad.ts` |
| Astro | `src/middleware.ts` |
| React Router, Remix | `app/entry.server.tsx` |
| AWS Lambda (serverless.yml, SAM) | each handler, wrapped in `deming.lambda` |
| Python (FastAPI, Django, Flask and others) | `import cortad.auto` in the module that builds the app |

A file the project does not have is written. Names `CORTAD_API_KEY` in the project's example env file. Running it again changes nothing.

In a Node service, add also edits each source file that reads the signed-in user from Auth.js, NextAuth, Better Auth, Clerk or Supabase: it puts `deming.identify(...)` on the line after that read, and imports `deming` from `cortad`.

In a Go service, add pins `github.com/cortad/cortad/go` with `go get`, puts its blank `auto` import in the file whose `main` starts the server, and hands `cortad.Client()` to each model client that builds its own HTTP client. A client it cannot wire is printed with the line it needs.

### Verify

```sh
npx -y cortad@latest verify
```

Lists the Deming lines in the project. Where the register line is in, it tests capture inside the project with its own installed client libraries, against a local stand-in for a model and for Cortad. Then it sends one sample conversation.

### Remove

```sh
npx -y cortad@latest remove
```

Takes out the register line and the `deming.identify` lines add put in, uninstalls `cortad` where nothing else uses it, removes `CORTAD_API_KEY` from the example env file, deletes the project description stored in Cortad, and removes `.cortad`.

### Session replay

```sh
npx -y cortad@latest replay [the app's address]
```

Prints the session replay tag. Add it once to the app's shared HTML. The tag records what people see and do on screen, masks every input and links recordings to conversations.

### Past conversations

```sh
<export> | npx -y cortad@latest send-history --preview
```

Preview the app's past conversations locally without transmitting them.

```sh
<export> | npx -y cortad@latest send-history <setup code>
```

Import the conversations into Cortad. The command needs `CORTAD_API_KEY` in its environment, set to the key the deployed app runs with. Each person's and conversation's id is digested with that key, so a development or staging key sends ids that never join the app's own turns. Export instructions are available at https://cortad.com/skills/history.md.

With `CORTAD_MASK=health` set, both commands mask every message for health identifiers as well, as the app's own turns are masked, and say how many they masked.

## JavaScript

`npx -y cortad@latest add` is the whole integration. It adds this line first in the file the server starts from:

```js
import "cortad/register"
```

Each request the server answers is a turn, and every model call made while answering is in it, whichever client makes it. A turn carries the app's instructions, the messages, tool calls, the answer the person received, and the app's other requests on the way, with timing and status. The conversation is read from an id in the route, body or query, and a conversation with no id is joined by what was said. The person is the user the app's own sign-in left on the request (Passport's `req.user`, express-jwt's `req.auth`, a server-side session's user, an API Gateway authorizer's), or the one `deming.identify` names; an app behind its own gateway can name the header that gateway sets in `CORTAD_USER_HEADER`. Nothing else a request carries names anyone, and a turn with no person is anonymous.

`CORTAD_USER_HEADER` is safe only when all three of these hold; otherwise a client can name any person it likes:

- The gateway overwrites the header on every request and never appends to it.
- The gateway strips any copy a client sends, including spellings with underscores (`X_User_Id` for `X-User-Id`), or the app server drops headers with underscores.
- The app cannot be reached except through the gateway.

| What | Covered |
|---|---|
| Model APIs | OpenAI chat and Responses (and every compatible endpoint: Azure, Groq, Fireworks, OpenRouter, Together, DeepSeek, xAI, Mistral, vLLM, LiteLLM), Anthropic, Gemini and Vertex (REST and gRPC), Bedrock Converse and InvokeModel, Vertex rawPredict, Cohere, Ollama, Hugging Face TGI and Inference, legacy completions; whole and streamed |
| Realtime | OpenAI and Azure Realtime, Gemini Live, over WebSocket |
| Transports | fetch, node:http and https, node:http2, gRPC, WebSocket |
| Clients, tested by major version | openai 4 to 7, @anthropic-ai/sdk 0.39 and 1, groq-sdk 0 and 1, @google/generative-ai, @google/genai 1 and 3, @google-ai/generativelanguage, @google-cloud/aiplatform, @mistralai/mistralai 1, cohere-ai 7, the Vercel AI SDK 4, 5 and 7, LangChain, axios, got, node-fetch |
| Servers | Node's http server and every framework on it (Express, Fastify, Koa, Hono, NestJS, Next.js, SvelteKit, Nuxt, Astro, React Router), Bun.serve, Deno.serve, and chat over WebSocket (ws, Socket.IO on any transport): each message a turn |
| Runtimes | Node.js 22, 24 and 26, Bun, Deno; `deming.handler` for Workers and edge functions, `deming.lambda` for AWS Lambda |

Astro loads its middleware on the first request a server answers. To watch that request too, start the standalone server with `node --import cortad/register ./dist/server/entry.mjs`.

For what a request does not show, import Deming:

```js
import { deming } from "cortad"
```

| Method | Usage |
|---|---|
| `deming.context({ user, conversation, properties, replay, visit })` | Name the person and conversation of the request being answered. |
| `deming.run(fn, { user, conversation })` | A turn around work no request starts, such as a queue job. |
| `deming.handler(handler)` | A turn around each request of a fetch-style handler: Cloudflare Workers, Bun, Deno, edge functions. |
| `deming.begin({ user, conversation, input, properties, replay, visit })` | Begin a turn. |
| `turn.end(output)` | Complete the turn with the AI's response. |
| `deming.wrap(client)` | Instrument a model provider client. |
| `deming.signal(turnId, name, { comment })` | Associate a signal with a turn. |
| `deming.identify(user, traits)` | Name the person of the request being answered, and lay their traits (plan, role) on their turns. |
| `deming.hide(...phrases)` | Masks these words anywhere in the current request's turn, at most 100 phrases of 200 characters each. Outside a request it does nothing and warns once; mask the text yourself before the call. |
| `deming.flush()` | Flush buffered turns. |
| `deming.otlp()` | Obtain OpenTelemetry exporter configuration. |
| `deming.ids` | A span processor that copies `gen_ai.conversation.id`, `user.id` and `cortad.visit` onto every span started under the span that carries them. |

With the register line in, `deming.wrap(client)` returns the client as it is. Without it, `deming.wrap(client)` supports OpenAI, Anthropic and Google GenAI.
Any endpoint reached through the OpenAI client is captured the same way, such as Azure OpenAI, Groq, OpenRouter, vLLM or Ollama.

For the Vercel AI SDK, use `deming.wrap(ai)`.

For the OpenAI Agents SDK, use `setDefaultOpenAIClient(deming.wrap(new OpenAI()))`.

`deming.flush()` returns a promise that never rejects. Use it with `waitUntil()` or `after()` when the application runs in a serverless environment.

## Python

`uvx cortad@latest add` is the whole integration for a Python app, as `npx -y cortad@latest add` is for Node. It installs `cortad` with the project's own manager (uv, Poetry, Pipenv or pip) and puts this line first in the module the server starts from:

```python
import cortad.auto  # noqa: F401  # isort: skip
```

Django gets it in `wsgi.py` and `asgi.py`; FastAPI, Starlette, Flask and the others in the module that builds the app. An example app inside a library's repository takes the package in its own dependency group.

| What | Covered |
|---|---|
| Clients | httpx, requests, urllib3, urllib, http.client, aiohttp, botocore (Bedrock, its event streams included), grpcio (Gemini and Vertex), websockets, websocket-client; every model API the Node package reads |
| Servers | uvicorn, Hypercorn, Daphne, gunicorn, waitress, werkzeug, wsgiref; Starlette and FastAPI, Django, Flask, Quart, Litestar, Sanic, Tornado, aiohttp.web; chat over WebSockets under ASGI and over Socket.IO (python-socketio): each message a turn |
| Python | 3.9 to 3.14 |

For what a request does not show, import Deming:

```python
from cortad import deming
```

The Python package exposes the same methods as the Node one, using keyword arguments. Without the line, `deming.wrap(client)` supports OpenAI, AsyncOpenAI, AzureOpenAI, Anthropic, AsyncAnthropic and `genai.Client()`.

## Environment variables

| Variable | Description |
|---|---|
| `CORTAD_API_KEY` | The API key from your Cortad account. |
| `CORTAD_DISABLED=1` | Disables every Deming call. |
| `CORTAD_URL` | Overrides the endpoint for a review deployment. Accepts only cortad.com or the local machine. |
| `CORTAD_MASK=health` | Also masks the identifiers a health conversation carries, labelled by their HIPAA Safe Harbor category. See [SECURITY.md](SECURITY.md) for the list. |

Without an API key, every Deming call is a no-op.

## Runtime

Cortad introduces no network dependency into the application's request path. Instrumentation calls return immediately.

Turns are serialized and compressed with gzip for background delivery. Requests have a five-second timeout and use backoff on HTTP 429 and 5xx responses. The buffer has a fixed capacity and discards its oldest entries when full.

Instrumentation errors remain isolated from the application. The register line changes no request, no response and nothing a client returns: it reads requests and responses as they pass, from the runtime's own diagnostics channels where they exist. Reading, masking and encoding happen on the background flush, never in a request.

## Performance

Measured with Node.js 26: medians from test/bench.mjs, and of three runs of test/bench-capture.mjs.

| Operation | Overhead | CI budget |
|---|---:|---:|
| A turn around a request that makes no model call | 171 ns | 300 ns |
| A whole JSON request with its events, inside its turn | 286 ns | 800 ns |
| An outbound request outside a turn | 7 ns | 100 ns |
| An outbound request inside a turn | 94 ns | 1 µs |
| A model call with a 20 KB prompt | 178 ns | 10 µs |
| Each streamed chunk | 10 ns | 200 ns |
| Begin and end a turn | 302 ns | 2 µs |
| Wrapped OpenAI chat call | 251 ns | 10 µs |
| `deming.identify` with an id and one trait, inside a turn, a new person each call | 146 ns | 500 ns |
| The longest the event loop waits while a 17 MiB turn of ten calls is masked and sent | 55 ms | 150 ms |
| The same, with `CORTAD_MASK=health` | 136 ms | 400 ms |

Python 3.14 on the same machine, from test/python/bench_capture.py (no CI budget column: its budgets are in that file):

| Operation | Overhead |
|---|---:|
| A turn around a request, under ASGI | 2.8 µs |
| A turn around a request, under WSGI | 2.7 µs |
| An outbound request outside a turn | 107 ns |
| An outbound request inside a turn | 652 ns |
| A model call with a 20 KB prompt | 1.3 µs |
| Each streamed chunk | 212 ns |
| `deming.identify` with an id and one trait, inside a turn, a new person each call | 425 ns |

Network requests were replaced with fixed responses to isolate the cost of instrumentation. CI fails the build if any operation exceeds its budget; on a slower machine, such as a CI runner, the register line's budgets are scaled by how much slower it dispatches the same request.

## Identity and authentication

A person's and a conversation's identifiers leave the application as HMAC-SHA256 digests keyed with its API key, of which Cortad keeps only a SHA-256, and Cortad keys them again with the account's own key before storing them.

The API key remains inside the application. Each request is authenticated with an HMAC signature generated using that key.

## OpenTelemetry

For applications already instrumented with OpenTelemetry, `deming.otlp()` provides the exporter with Cortad's endpoint and a token derived from the API key. The token is restricted to trace ingestion.

Add `deming.ids` to the same tracer provider, so a long reply exported in several batches still names its conversation and person.

## Local files

| File | Purpose |
|---|---|
| `.cortad/deming.json` | Local preview of the AI implementation. |
| `.cortad/session.json` | Setup session, valid for 24 hours and readable only by the local user. |
| `.cortad/.gitignore` | Excludes both files from Git. |

## Licence

Yours to run and to read, for connecting your own app to Cortad. Not to redistribute or to rebuild as a service. See LICENSE.
