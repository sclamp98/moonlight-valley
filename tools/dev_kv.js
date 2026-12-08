"use strict";
/* Local stand-in for "Vercel KV / Upstash Redis REST API", for tests only: node tools/dev_kv.js <port> [token]
   Implements only what api/_store.js actually calls: POST / with a JSON array body ["GET", key] or
   ["SET", key, value], Bearer-token auth, { "result": ... } responses — enough to test the real api/_store.js,
   api/library-*.js against. Real Vercel KV / Upstash is NOT involved; see api/_store.js's comment on why the
   real wire format couldn't be verified from this offline sandbox. */
const http = require("http");
const port = +process.argv[2] || 8181;
const token = process.argv[3] || "test-kv-token";
const db = new Map();

http.createServer((req, res) => {
  if (req.method !== "POST") { res.statusCode = 405; return res.end("{}"); }
  const auth = req.headers.authorization || "";
  if (auth !== "Bearer " + token) { res.statusCode = 401; return res.end(JSON.stringify({ error: "unauthorized" })); }
  let body = ""; req.on("data", (d) => (body += d));
  req.on("end", () => {
    let cmd; try { cmd = JSON.parse(body || "[]"); } catch (e) { res.statusCode = 400; return res.end(JSON.stringify({ error: "bad json" })); }
    if (!Array.isArray(cmd) || !cmd.length) { res.statusCode = 400; return res.end(JSON.stringify({ error: "bad command" })); }
    const [op, key, value] = cmd;
    res.setHeader("Content-Type", "application/json");
    if (String(op).toUpperCase() === "GET") return res.end(JSON.stringify({ result: db.has(key) ? db.get(key) : null }));
    if (String(op).toUpperCase() === "SET") { db.set(key, String(value)); return res.end(JSON.stringify({ result: "OK" })); }
    res.statusCode = 400; res.end(JSON.stringify({ error: "unsupported command (this stand-in only implements GET/SET)" }));
  });
}).listen(port, () => console.log("dev kv on " + port));
