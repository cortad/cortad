import { createServer } from "node:http";

// Cortad's API as a slow one: it takes DELAY_MS to answer a delivery, and says when each came.
const arrivals = [];
const server = createServer((req, res) => {
  if (req.url === "/__arrivals") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(arrivals));
  }
  req.resume();
  req.on("end", () => {
    const arrived = Date.now();
    setTimeout(() => {
      arrivals.push({ arrived, answered: Date.now() });
      res.writeHead(202, { "content-type": "application/json" });
      res.end("{}");
    }, Number(process.env.DELAY_MS));
  });
});
server.listen(0, "127.0.0.1", () => process.stdout.write(`http://127.0.0.1:${server.address().port}\n`));
