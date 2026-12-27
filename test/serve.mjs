import { fake } from "./fake.mjs";

// The stand-in server for the Python tests: prints its origin, then serves until stopped.
const server = await fake();
process.stdout.write(`${server.origin}\n`);
