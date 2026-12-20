"use strict";
/* Standalone Node.js adapter: runs the WHOLE site on any host that can run Node (VPS, Docker, Railway, Render, Fly…).

     /api/v1/*      -> the portable API (server/app.js)
     /api/<name>    -> the existing legacy functions in api/*.js (room, auth, admin-login, library-*…), mounted unchanged
     everything else-> static files from the repository root, with an allowlist (never server code, SQL, scripts,
                       docs, dependency manifests, dotfiles, or anything that is not meant to be public)

   Security headers for static files come from vercel.json (single source of truth), so both hosts send the same ones.
   Start:  node server/adapters/node.js    (PORT, DATABASE_URL, … — see docs/ENV.md) */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { getApp } = require("../bootstrap");
const { startScheduler } = require("../scheduler");

const ROOT = path.resolve(__dirname, "..", "..");
const DENY_DIRS = new Set(["server", "tools", "patches", "screenshots", "shots", "node_modules", "docs", "scripts", "api"]);
const DENY_FILES = new Set(["package.json", "package-lock.json", "vercel.json", "dockerfile", ".dockerignore", ".gitignore", ".vercelignore", ".nvmrc", ".env.example"]);
const DENY_EXT = new Set([".md", ".sql", ".env", ".pem", ".key", ".log"]);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp4": "video/mp4", ".webm": "video/webm", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".vtt": "text/vtt; charset=utf-8", ".zip": "application/zip", ".bin": "application/octet-stream" };

/* ---- headers from vercel.json ---- */
function loadHeaderRules(file = path.join(ROOT, "vercel.json")) {
  let cfg; try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return []; }
  return (cfg.headers || []).map((h) => ({
    re: new RegExp("^" + String(h.source).split("(.*)").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$"),
    headers: h.headers || [],
  }));
}
function headersFor(rules, urlPath) {
  const out = {};
  for (const r of rules) if (r.re.test(urlPath)) for (const h of r.headers) out[h.key] = h.value;     // later, more specific rules override earlier ones
  return out;
}

/* ---- static files ---- */
function resolveStatic(urlPath) {
  let p; try { p = decodeURIComponent(urlPath); } catch (e) { return null; }
  if (p.includes("\0") || p.includes("\\")) return null;
  const parts = p.split("/").filter(Boolean);
  if (parts.some((s) => s === ".." || s.startsWith("."))) return null;           // no traversal, no dotfiles (.git, .env…)
  if (parts.length && DENY_DIRS.has(parts[0].toLowerCase())) return null;
  const last = (parts[parts.length - 1] || "").toLowerCase();
  if (DENY_FILES.has(last) || DENY_EXT.has(path.extname(last))) return null;
  let file = path.join(ROOT, ...parts);
  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) return null;
  try {
    const st = fs.statSync(file);
    if (st.isDirectory()) { file = path.join(file, "index.html"); return fs.statSync(file).isFile() ? { file, st: fs.statSync(file) } : null; }
    return st.isFile() ? { file, st } : null;
  } catch (e) { return null; }
}

function serveStatic(req, res, urlPath, headerRules) {
  if (req.method !== "GET" && req.method !== "HEAD") { res.statusCode = 405; res.setHeader("Allow", "GET, HEAD"); return res.end(); }
  const hit = resolveStatic(urlPath);
  if (!hit) { res.statusCode = 404; res.setHeader("Content-Type", "text/plain; charset=utf-8"); return res.end("Not found"); }
  const { file, st } = hit;
  for (const [k, v] of Object.entries(headersFor(headerRules, urlPath))) res.setHeader(k, v);
  const ext = path.extname(file).toLowerCase();
  res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
  res.setHeader("Accept-Ranges", "bytes");
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  res.setHeader("ETag", etag); res.setHeader("Last-Modified", st.mtime.toUTCString());
  if (!res.hasHeader("Cache-Control")) res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  if (req.headers["if-none-match"] === etag) { res.statusCode = 304; return res.end(); }
  let start = 0, end = st.size - 1;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = parseInt(m[1], 10); if (m[2]) end = Math.min(end, parseInt(m[2], 10)); } else { start = Math.max(0, st.size - parseInt(m[2], 10)); }
    if (!(start <= end) || start >= st.size) { res.statusCode = 416; res.setHeader("Content-Range", `bytes */${st.size}`); return res.end(); }
    res.statusCode = 206; res.setHeader("Content-Range", `bytes ${start}-${end}/${st.size}`);
  }
  res.setHeader("Content-Length", end - start + 1);
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
}

/* ---- legacy api/*.js (Vercel-style handlers) ---- */
function loadLegacy() {
  const map = new Map(), dir = path.join(ROOT, "api");
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".js") || f.startsWith("_") || f === "v1.js") continue;
    const mod = require(path.join(dir, f));
    if (typeof mod === "function") map.set(f.slice(0, -3), mod);
  }
  return map;
}

function createServer({ env = process.env, log = console } = {}) {
  const app = getApp(env, log);
  const rules = loadHeaderRules(), legacy = loadLegacy();
  const server = http.createServer((req, res) => {
    const urlPath = String(req.url || "/").split("?")[0];
    if (urlPath === "/api/v1" || urlPath.startsWith("/api/v1/")) return void app.handle(req, res);
    if (urlPath.startsWith("/api/")) {
      const h = legacy.get(urlPath.slice(5).replace(/\/+$/, ""));
      if (h) return void Promise.resolve(h(req, res)).catch(() => { if (!res.headersSent) { res.statusCode = 500; res.end(); } });
      res.statusCode = 404; res.setHeader("Content-Type", "application/json"); return res.end('{"error":"not_found"}');
    }
    return serveStatic(req, res, urlPath, rules);
  });
  server.headersTimeout = 20000; server.requestTimeout = 60000; server.keepAliveTimeout = 5000;
  return { server, app };
}

if (require.main === module) {
  const { server, app } = createServer();
  const { config, db } = app.services;
  const scheduler = config.ok ? startScheduler({ services: app.services, intervalSec: config.maintenanceIntervalSec, log: console }) : null;
  server.listen(config.port, () => console.log(`[mv] listening on :${config.port}` + (config.ok ? "" : " (API disabled: configuration incomplete, see docs/ENV.md)")));
  const stop = () => { if (scheduler) scheduler.stop(); server.close(async () => { try { await app.close(); } catch (e) { /* ignore */ } process.exit(0); }); setTimeout(() => process.exit(1), 10000).unref(); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}

module.exports = { createServer, resolveStatic, loadHeaderRules, headersFor };
