import { tool } from "ai";
import { z } from "zod";

export const lookupPolicy = tool({
  description: "Look up a policy by its number and return cover details.",
  inputSchema: z.object({ policyNumber: z.string() }),
  execute: async ({ policyNumber }) => ({ policyNumber, cover: "comprehensive" }),
});

export const openClaim = tool({
  description: "Open a new motor claim for a policy.",
  inputSchema: z.object({ policyNumber: z.string(), summary: z.string() }),
  execute: async ({ policyNumber }) => ({ claimId: `C-${policyNumber}` }),
});
