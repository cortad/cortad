# How long setup takes

A coding agent sets Cortad up from one pasted line: the setup page's address and a setup code. Each run
below is Claude Code, headless (`claude -p`, Opus), with no memory or project instructions, given that
one line in a fresh clone of an app it had never seen. The clock runs from the prompt to the agent's
last word, after `verify` passed. The commands came from the npm and PyPI releases named, the setup page
was cortad.com's, and Cortad's API was a local stand-in answering as the real one does.

## JavaScript, TypeScript and Python (9 Dec 2026, cortad 3.1.3, the Python package 1.1.3)

| App | Stack | Seconds |
|---|---|---:|
| [AnythingLLM](https://github.com/Mintplex-Labs/anything-llm) | Express, yarn | 29.1 |
| [Chatbot UI](https://github.com/mckaywrigley/chatbot-ui) | Next.js 14 | 31.7 |
| [Vercel Chat SDK](https://github.com/vercel/chatbot) | Next.js, pnpm | 34.5 |
| [AI SDK Python streaming](https://github.com/vercel-labs/ai-sdk-preview-python-streaming) | FastAPI | 34.5 |
| [LibreChat](https://github.com/danny-avila/LibreChat) | Express, two servers | 49.4 |
| [django-ai-assistant](https://github.com/vintasoftware/django-ai-assistant) | Django, Poetry | 50.0 |
| A private Express app | Express | 27.6 |

Median 34.5 seconds; every run passed verify.

## Go (9 Dec 2026, cortad 3.3.3, the Go module 1.0.0)

| App | Stack | Seconds |
|---|---|---:|
| [gchatgpt](https://github.com/zerodha/gchatgpt) | net/http, its own OpenAI client | 43.6 |
| [LINE-Bot-ChatSummarizer](https://github.com/kkdai/LINE-Bot-ChatSummarizer) | net/http, go-openai | 51.9 |

In both, `add` named the one client line Go needs and the agent made it; both passed verify.

## The setup page with identification first (9 Dec 2026, cortad 3.3.4)

The private Express app again, with the agent recommending identification and then session replay at the
end: 37.2 seconds, verify passed.
