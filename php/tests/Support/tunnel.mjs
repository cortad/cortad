import { readFileSync } from "node:fs";
import { createServer as http } from "node:http";
import { createServer as https } from "node:https";
import net from "node:net";

// An https server that answers 202, and an HTTP proxy that tunnels to it with CONNECT. GET /__seen on
// the proxy says what each was asked.
const seen = { connects: [], posts: 0 };
const target = https({ key: readFileSync(process.env.KEY), cert: readFileSync(process.env.CERT) }, (req, res) => {
  req.resume();
  req.on("end", () => {
    seen.posts += 1;
    res.writeHead(202, { "content-type": "application/json" });
    res.end("{}");
  });
});

const proxy = http((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(seen));
});
proxy.on("connect", (req, client, head) => {
  seen.connects.push({ target: req.url, auth: req.headers["proxy-authorization"] ?? "" });
  const upstream = net.connect(target.address().port, "127.0.0.1", () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on("error", () => client.destroy());
  client.on("error", () => upstream.destroy());
});

target.listen(0, "127.0.0.1", () =>
  proxy.listen(0, "127.0.0.1", () =>
    process.stdout.write(JSON.stringify({ target: target.address().port, proxy: proxy.address().port }) + "\n")));
