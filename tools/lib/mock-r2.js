"use strict";
/* A local stand-in for Cloudflare R2 (SIMULATION, not the real service). Speaks just enough S3 path-style HTTP for the tests:
   PUT/GET/HEAD/DELETE /<bucket>/<key>, and REFUSES any request whose SigV4 query signature, expiry, signed Content-Type or
   method does not check out — so the tests prove the URLs the server hands out are really usable and really scoped. */
const http = require("http");
const { presignUrl } = require("../../server/services/r2");

function createMockR2({ accessKeyId = "AKIATESTKEY", secretAccessKey = "test-secret-key-0123456789", bucket = "mv-test", tls = false } = {}) {
  const objects = new Map(); const log = [];
  const handler = (req, res) => {
    // The real bucket needs a CORS rule for the dashboard origin (documented in docs/DEPLOYMENT.md); the stand-in answers like a bucket that has one.
    res.setHeader("Access-Control-Allow-Origin", "*"); res.setHeader("Access-Control-Allow-Methods", "PUT, GET, HEAD"); res.setHeader("Access-Control-Allow-Headers", "content-type"); res.setHeader("Access-Control-Expose-Headers", "ETag");
    if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
    const u = new URL(req.url, "http://x"); const q = Object.fromEntries(u.searchParams);
    const deny = (code, why) => { log.push({ method: req.method, path: u.pathname, denied: why }); res.statusCode = code; res.end(why); };
    const host = req.headers.host;
    const amz = q["X-Amz-Date"]; if (!amz || !q["X-Amz-Signature"]) return deny(403, "unsigned");
    const date = new Date(`${amz.slice(0, 4)}-${amz.slice(4, 6)}-${amz.slice(6, 8)}T${amz.slice(9, 11)}:${amz.slice(11, 13)}:${amz.slice(13, 15)}Z`);
    if (Date.now() > date.getTime() + Number(q["X-Amz-Expires"]) * 1000) return deny(403, "expired");
    const signed = String(q["X-Amz-SignedHeaders"] || "").split(";"); const headers = {};
    for (const h of signed) if (h !== "host") { if (req.headers[h] === undefined) return deny(403, "missing signed header " + h); headers[h] = req.headers[h]; }
    const query = {}; for (const [k, v] of Object.entries(q)) if (!k.startsWith("X-Amz-")) query[k] = v;
    const want = presignUrl({ method: req.method, host, path: decodeURIComponent(u.pathname), query, headers, expires: Number(q["X-Amz-Expires"]), accessKeyId, secretAccessKey, date, scheme: tls ? "https" : "http" });
    if (new URL(want).searchParams.get("X-Amz-Signature") !== q["X-Amz-Signature"]) return deny(403, "signature mismatch");
    const m = new RegExp(`^/${bucket}/(.+)$`).exec(decodeURIComponent(u.pathname)); if (!m) return deny(404, "no bucket");
    const key = m[1];
    if (req.method === "PUT") { const chunks = []; req.on("data", (d) => chunks.push(d)); req.on("end", () => { objects.set(key, { body: Buffer.concat(chunks), contentType: req.headers["content-type"] || "application/octet-stream" }); log.push({ method: "PUT", key }); res.statusCode = 200; res.end(); }); return; }
    const o = objects.get(key);
    if (req.method === "DELETE") { objects.delete(key); res.statusCode = 204; return res.end(); }
    if (!o) { res.statusCode = 404; return res.end(); }
    if (req.method === "HEAD") { res.writeHead(200, { "Content-Length": o.body.length, "Content-Type": o.contentType }); return res.end(); }
    if (req.method === "GET") {
      const r = /bytes=(\d+)-(\d+)/.exec(req.headers.range || ""); const body = r ? o.body.subarray(+r[1], +r[2] + 1) : o.body;
      res.writeHead(r ? 206 : 200, { "Content-Length": body.length, "Content-Type": o.contentType }); return res.end(body);
    }
    deny(405, "method");
  };
  let server;
  if (tls) {   // throwaway self-signed certificate, generated per run, never stored
    const { execFileSync } = require("child_process"), fs = require("fs"), os = require("os"), path = require("path");
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "mvtls-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(d, "k.pem"), "-out", path.join(d, "c.pem"), "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
    server = require("https").createServer({ key: fs.readFileSync(path.join(d, "k.pem")), cert: fs.readFileSync(path.join(d, "c.pem")) }, handler); fs.rmSync(d, { recursive: true, force: true });
  } else server = http.createServer(handler);
  return new Promise((r) => server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    r({ port, objects, log, bucket, accessKeyId, secretAccessKey,
      env: { R2_ACCOUNT_ID: "acct", R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_BUCKET: bucket, R2_ENDPOINT_HOST: `127.0.0.1:${port}`, R2_ENDPOINT_SCHEME: tls ? "https" : "http" },
      close: () => new Promise((x) => { server.closeAllConnections(); server.close(x); }) });
  }));
}
module.exports = { createMockR2 };
