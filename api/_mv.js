"use strict";
/* Moonlight Valley — shared helpers for the co-op API (Vercel Node functions).
   Files in api/ that start with "_" are not exposed as endpoints.

   Design: no database. A room is just a name + a key that only the server can compute:
       roomId = <base36 time>_<random>          key = HMAC-SHA256(MV_ROOM_SECRET, "room:" + roomId)
   The invite code "MV2.<roomId>.<key>" is the only credential. /api/auth turns a valid (roomId, key) into a short-lived
   Ably token that may use ONE channel ("mv:<roomId>") and nothing else. No secret ever reaches the browser. */
const crypto = require("crypto");

const ROOM_TTL_MS = 12 * 3600 * 1000;           // a room code stops working after 12 h
const TOKEN_TTL_MS = 3600 * 1000;               // Ably tokens live 1 h (the client renews them)
const ROOM_RE = /^[a-z0-9]{6,10}_[A-Za-z0-9_-]{10,12}$/;
const KEY_RE = /^[A-Za-z0-9_-]{32,64}$/;
const CLIENT_RE = /^[A-Za-z0-9_-]{1,40}$/;

function config() {
  const ably = process.env.ABLY_API_KEY || "", secret = process.env.MV_ROOM_SECRET || "", i = ably.indexOf(":");
  if (i < 1 || i === ably.length - 1) return null;
  if (secret.length < 24) return null;
  return { keyName: ably.slice(0, i), keySecret: ably.slice(i + 1), roomSecret: secret };
}
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const roomKey = (roomSecret, roomId) => b64u(crypto.createHmac("sha256", roomSecret).update("room:" + roomId).digest()).slice(0, 43);
function newRoomId(now = Date.now()) { return now.toString(36) + "_" + b64u(crypto.randomBytes(9)).slice(0, 12); }
function roomAge(roomId, now = Date.now()) { const t = parseInt(String(roomId).split("_")[0], 36); return isFinite(t) ? now - t : Infinity; }
function sameKey(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }
const channelOf = (roomId) => "mv:" + roomId;

// Ably TokenRequest (https://ably.com/docs/api/token-request-spec): mac = base64(HMAC-SHA256(keySecret, keyName\nttl\ncapability\nclientId\ntimestamp\nnonce\n))
function tokenRequest(cfg, { clientId, capability, ttl = TOKEN_TTL_MS, timestamp = Date.now(), nonce = crypto.randomBytes(16).toString("hex") }) {
  const cap = JSON.stringify(capability);
  const text = [cfg.keyName, ttl, cap, clientId, timestamp, nonce].join("\n") + "\n";
  const mac = crypto.createHmac("sha256", cfg.keySecret).update(text).digest("base64");
  return { keyName: cfg.keyName, ttl, capability: cap, clientId, timestamp, nonce, mac };
}

// JSON body from Vercel's pre-parsed req.body, or read from the stream (local dev server). Always a plain object, never an array / null; too big -> null.
const isObj = (o) => !!o && typeof o === "object" && !Array.isArray(o) && !Buffer.isBuffer(o);
async function readJson(req, limit = 2048) {
  const cl = parseInt(req.headers && req.headers["content-length"], 10);
  if (isFinite(cl) && cl > limit) return null;
  if (isObj(req.body)) return JSON.stringify(req.body).length > limit ? null : req.body;
  if (typeof req.body === "string") { if (req.body.length > limit) return null; try { const j = JSON.parse(req.body); return isObj(j) ? j : null; } catch (e) { return null; } }
  if (req.body !== undefined && req.body !== null) return null;                       // already parsed by the platform into something that is not a plain object (an array, a number …)
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) return null; chunks.push(c); }
  try { const j = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); return isObj(j) ? j : null; } catch (e) { return null; }
}
function send(res, code, obj, extra) {
  res.statusCode = code; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff");
  for (const k in extra || {}) res.setHeader(k, extra[k]);
  res.end(JSON.stringify(obj));
}

/* ---------- abuse protection ----------
   Serverless instances don't share memory, so this limiter is BEST EFFORT (it stops a single client hammering one instance, and
   caps how fast one instance will mint rooms). For a hard limit add a Vercel Firewall rate-limit rule (see SECURITY.md). */
const BUCKETS = new Map();
function clientIp(req) {
  const h = req.headers || {};
  return String(h["x-vercel-forwarded-for"] || h["x-real-ip"] || (req.socket && req.socket.remoteAddress) || "unknown").split(",")[0].trim().slice(0, 64);
}
// true = allowed. rule = [max, windowMs]
function allow(key, [max, windowMs], now = Date.now()) {
  let b = BUCKETS.get(key);
  if (!b || now - b.t0 >= windowMs) { b = { t0: now, n: 0 }; BUCKETS.set(key, b); }
  b.n++;
  if (BUCKETS.size > 5000) for (const [k, v] of BUCKETS) if (now - v.t0 > 3600e3) BUCKETS.delete(k);       // bounded memory
  return b.n <= max ? true : Math.max(1, Math.ceil((b.t0 + windowMs - now) / 1000));
}
const LIMITS = {
  room: [[6, 60e3], [40, 3600e3]], auth: [[20, 60e3], [200, 3600e3]], roomGlobal: [[120, 60e3]],
  // Movie Library (single admin-controlled central library — see api/_admin.js, api/_store.js):
  adminLogin: [[8, 60e3], [30, 3600e3]],      // slow a password-guessing bot down without locking out a real typo
  adminLogout: [[20, 60e3]],
  libRead: [[120, 60e3]],                     // public: every player calls this on open (no login needed)
  libWrite: [[30, 60e3]],                     // admin-only (checked again inside the handler); still rate-limited in case the password leaks
  libToken: [[30, 60e3]],
};
function resetLimits() { BUCKETS.clear(); }

// Same-origin only (plus origins listed in MV_ALLOWED_ORIGINS, comma separated). A browser always sends Origin on a cross-site POST; scripts without
// one (curl) are not a browser attack, they are handled by the rate limit. No CORS headers are ever sent, so other sites cannot read our answers either.
function originAllowed(req) {
  const h = req.headers || {}, origin = h.origin, host = String(h["x-forwarded-host"] || h.host || "").split(",")[0].trim().toLowerCase();
  if (!origin) return h["sec-fetch-site"] !== "cross-site";
  let u; try { u = new URL(origin); } catch (e) { return false; }
  if (u.host.toLowerCase() === host) return true;
  const extra = String(process.env.MV_ALLOWED_ORIGINS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return extra.includes(origin.toLowerCase());
}

/* The one door every endpoint goes through: method, origin, content type, rate limit, and a catch-all so an internal error never leaks details. */
function endpoint(name, handler) {
  return async (req, res) => {
    try {
      if (req.method !== "POST") { return send(res, 405, { error: "method", message: "Use POST." }, { Allow: "POST" }); }
      if (!originAllowed(req)) return send(res, 403, { error: "origin", message: "This request isn't allowed from here." });
      if (name !== "room" && !/^application\/json\b/i.test(String((req.headers || {})["content-type"] || ""))) return send(res, 415, { error: "content_type", message: "Send JSON." });
      const ip = clientIp(req);
      for (const [i, rule] of (LIMITS[name] || []).entries()) { const r = allow(`${name}:${i}:${ip}`, rule); if (r !== true) return send(res, 429, { error: "rate_limited", message: "Too many requests. Wait a moment and try again." }, { "Retry-After": String(r) }); }
      if (name === "room") { const g = allow("room:global", LIMITS.roomGlobal[0]); if (g !== true) return send(res, 429, { error: "rate_limited", message: "The co-op server is busy. Try again in a minute." }, { "Retry-After": String(g) }); }
      return await handler(req, res);
    } catch (e) {
      try { console.error("[mv-api]", name, e && e.message ? String(e.message).slice(0, 200) : "error"); } catch (x) { /* ignore */ }
      if (!res.headersSent) return send(res, 500, { error: "server_error", message: "Something went wrong on the co-op server. Try again." });
    }
  };
}
const notConfigured = (res) => send(res, 503, { error: "not_configured", message: "Co-op server isn't set up yet: the site owner must set ABLY_API_KEY and MV_ROOM_SECRET in Vercel (see README-MIGRATION.md)." });

module.exports = { endpoint, allow, resetLimits, clientIp, originAllowed, LIMITS, config, roomKey, newRoomId, roomAge, sameKey, channelOf, tokenRequest, readJson, send, notConfigured, ROOM_TTL_MS, TOKEN_TTL_MS, ROOM_RE, KEY_RE, CLIENT_RE };
