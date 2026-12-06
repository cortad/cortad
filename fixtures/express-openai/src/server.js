const express = require("express");
const OpenAI = require("openai");
const fs = require("fs");

const client = new OpenAI();
const system = fs.readFileSync(__dirname + "/prompts/support.md", "utf8");
const tools = [
  {
    type: "function",
    function: {
      name: "run_line_test",
      description: "Runs a line test on the customer's broadband line.",
      parameters: { type: "object", properties: { accountId: { type: "string" } }, required: ["accountId"] },
    },
  },
];

const app = express();
app.post("/chat", async (req, res) => {
  const flagged = await client.moderations.create({ model: "omni-moderation-latest", input: req.body.message });
  if (flagged.results[0].flagged) return res.json({ reply: "I can't help with that." });
  const completion = await client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [{ role: "system", content: system }, { role: "user", content: req.body.message }],
    tools,
  });
  res.json({ reply: completion.choices[0].message.content });
});
const pattern = /["'(]/g;
app.listen(3000);
