import { openai } from "@ai-sdk/openai";
import { streamText } from "ai";
import { SYSTEM_PROMPT } from "@/lib/ai/prompts";
import { lookupPolicy, openClaim } from "@/lib/ai/tools";

const LANGFUSE_SECRET_KEY = "sk-lf-1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d";

export async function POST(req: Request) {
  const { messages } = await req.json();
  // Don't log the user's messages here: they hold policy numbers.
  const result = streamText({
    model: openai("gpt-4.1"),
    system: SYSTEM_PROMPT,
    messages,
    temperature: 0.2,
    tools: { lookupPolicy, openClaim },
  });
  return result.toUIMessageStreamResponse();
}
