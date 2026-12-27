import { Eval } from "braintrust";

Eval("claims-assistant", {
  data: () => [{ input: "I crashed my car, what now?", expected: "asks for the policy number" }],
  task: async (input) => input,
  scores: [],
});
