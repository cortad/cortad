# Cortad

Add Cortad Deming to your AI application.

Cortad v3 has no dependencies. It supports Node.js 20 or later and Python 3.9 or later.

## Setup

Give your coding agent the following page and the setup code from your Cortad account:

https://cortad.com/skill.md

The agent will follow the setup instructions for this project.

## Commands

### Describe

`npx -y cortad describe <setup code>`

For Python projects, use `uvx cortad describe <setup code>`.

An algorithm selects the lines in the project's Git-tracked files that describe how its AI works, including model calls and their settings, prompts, tool definitions, evals and rules.

The command writes a local preview to `.cortad/deming.json` and masks values that resemble secrets. Only the setup code is transmitted during this step.

### Send

`npx -y cortad send`

Scans the preview for secrets again and submits it to Cortad.

### Verify

`npx cortad verify`

Lists the Deming integration lines in the project and sends one sample conversation.

### Session replay

`npx -y cortad replay [the app's address]`

Prints the session replay tag. Add it once to the app's shared HTML. The tag records what people see and do on screen, masks every input and links recordings to conversations.

### Past conversations

`<export> | npx -y cortad send-history --preview`

Preview the app's past conversations locally without transmitting them.

`<export> | npx -y cortad send-history <setup code>`

Import the conversations into Cortad. Export instructions are available at https://cortad.com/skills/history.md.

## JavaScript

Install with `npm install cortad`.

Import Deming:

`import { deming } from "cortad"`

| Method | Usage |
|---|---|
| `deming.begin({ user, conversation, input, properties, replay, visit })` | Begin a turn. |
| `turn.end(output)` | Complete the turn with the AI's response. |
| `deming.wrap(client)` | Instrument a model provider client. |
| `deming.signal(turnId, name, { comment })` | Associate a signal with a turn. |
| `deming.identify(user, traits)` | Associate traits with a person. |
| `deming.flush()` | Flush buffered turns. |
| `deming.otlp()` | Obtain OpenTelemetry exporter configuration. |
| `deming.ids` | A span processor that copies `gen_ai.conversation.id`, `user.id` and `cortad.visit` onto every span started under the span that carries them. |

`deming.wrap(client)` supports OpenAI, Anthropic and Google GenAI.
Any endpoint reached through the OpenAI client is captured the same way, such as Azure OpenAI, Groq, OpenRouter, vLLM or Ollama.

For the Vercel AI SDK, use `deming.wrap(ai)`.

For the OpenAI Agents SDK, use `setDefaultOpenAIClient(deming.wrap(new OpenAI()))`.

`deming.flush()` returns a promise that never rejects. Use it with `waitUntil()` or `after()` when the application runs in a serverless environment.

## Python

Install with `pip install cortad`.

Import Deming:

`from cortad import deming`

The Python package exposes the same methods, using keyword arguments.

`deming.wrap(client)` supports OpenAI, AsyncOpenAI, AzureOpenAI, Anthropic, AsyncAnthropic and `genai.Client()`.

## Environment variables

| Variable | Description |
|---|---|
| `CORTAD_API_KEY` | The API key from your Cortad account. |
| `CORTAD_DISABLED=1` | Disables every Deming call. |
| `CORTAD_URL` | Overrides the endpoint for a review deployment. Accepts only cortad.com or the local machine. |

Without an API key, every Deming call is a no-op.

## Runtime

Cortad introduces no network dependency into the application's request path. Instrumentation calls return immediately.

Turns are serialized and compressed with gzip for background delivery. Requests have a five-second timeout and use backoff on HTTP 429 and 5xx responses. The buffer has a fixed capacity and discards its oldest entries when full.

Instrumentation errors remain isolated from the application. Wrapping a provider client returns the original client and preserves the behavior of its streams and helper methods.

## Performance

Measured on an Apple M4 Pro running Node.js 26. Figures are the median of four runs.

| Operation | Overhead | CI budget |
|---|---:|---:|
| Begin and end a turn | 290 ns | 2 µs |
| Wrapped OpenAI chat call | 363 ns | 10 µs |

The unwrapped OpenAI SDK call took 17.9 µs. Network requests were replaced with a fixed response to isolate the cost of instrumentation.

CI fails the build if either operation exceeds its budget.

## Identity and authentication

A person's identifier is represented outside the application as the SHA-256 digest of `cortad:user:<id>`, and is stored by Cortad only as an HMAC digest generated with the account's key.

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
