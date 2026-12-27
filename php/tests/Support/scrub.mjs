import { scrub } from "../../../js/pii.mjs";

// Reads a JSON array of texts on stdin and writes each one as js/pii.mjs masks it.
let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
process.stdout.write(JSON.stringify(JSON.parse(input).map(scrub)));
