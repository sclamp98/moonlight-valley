"use strict";
/* Request-level security helpers: client IP, same-origin check, JSON body reading, response headers.
   No CORS headers are ever sent, so other sites cannot read API answers from a browser. */
const { HttpError, badRequest } = require("./errors");

const BASE_HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
});

function applyBaseHeaders(res) { for (const [k, v] of Object.entries(BASE_HEADERS)) res.setHeader(k, v); }

function sendJson(res, status, obj, extra) {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  for (const [k, v] of Object.entries(extra || {})) res.setHeader(k, v);
  res.end(JSON.stringify(obj));
}

/** Client IP. Forwarding headers are believed only when MV_TRUST_PROXY is on (a trusted proxy overwrites them). */
function clientIp(req, trustProxy) {
  const h = req.headers || {};
  if (trustProxy) {
    const v = h["x-vercel-forwarded-for"] || h["x-real-ip"] || String(h["x-forwarded-for"] || "").split(",")[0];
    if (v && String(v).trim()) return String(v).trim().slice(0, 64);
  }
  return String((req.socket && req.socket.remoteAddress) || "unknown").slice(0, 64);
}

/** Origin of the request must be this site (or an explicitly allowed origin). Used for every state-changing request. */
function originAllowed(req, config) {
  const h = req.headers || {};
  const host = String((config.trustProxy && h["x-forwarded-host"]) || h.host || "").split(",")[0].trim().toLowerCase();
  const fetchSite = String(h["sec-fetch-site"] || "").toLowerCase();
  const origin = h.origin;
  if (origin !== undefined) {
    if (origin === "null") return false;
    let u; try { u = new URL(origin); } catch (e) { return false; }
    if (fetchSite === "cross-site") return false;
    return (host !== "" && u.host.toLowerCase() === host) || config.allowedOrigins.includes(u.origin.toLowerCase());
  }
  // No Origin header: browsers always send one on cross-site writes, so this is a script/curl. Still refuse a browser that says cross/same-site.
  return !fetchSite || fetchSite === "same-origin" || fetchSite === "none";
}

/** PostgreSQL cannot store U+0000 in text/jsonb; reject it at the edge so it is a 400, never a database error. */
function hasNul(v, depth = 0) {
  if (typeof v === "string") return v.includes("\u0000");
  if (depth > 40 || !v || typeof v !== "object") return false;
  for (const k of Object.keys(v)) { if (k.includes("\u0000") || hasNul(v[k], depth + 1)) return true; }
  return false;
}
const noNul = (v) => { if (hasNul(v)) throw badRequest("Null characters are not allowed."); return v; };

const isObj = (o) => !!o && typeof o === "object" && !Array.isArray(o) && !Buffer.isBuffer(o);

/** JSON object body. Works with a platform-pre-parsed `req.body` (Vercel) or a raw stream (plain Node). */
async function readJson(req, limit = 64 * 1024) {
  const cl = parseInt(req.headers && req.headers["content-length"], 10);
  if (Number.isFinite(cl) && cl > limit) throw new HttpError(413, "payload_too_large", "The request body is too large.");
  if (isObj(req.body)) { if (JSON.stringify(req.body).length > limit) throw new HttpError(413, "payload_too_large", "The request body is too large."); return noNul(req.body); }
  if (typeof req.body === "string") {
    if (req.body.length > limit) throw new HttpError(413, "payload_too_large", "The request body is too large.");
    try { const j = JSON.parse(req.body); if (isObj(j)) return noNul(j); } catch (e) { /* fall through */ }
    throw badRequest("The request body must be a JSON object.");
  }
  if (req.body !== undefined && req.body !== null) throw badRequest("The request body must be a JSON object.");
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw new HttpError(413, "payload_too_large", "The request body is too large."); chunks.push(c); }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  try { const j = JSON.parse(text); if (isObj(j)) return noNul(j); } catch (e) { /* fall through */ }
  throw badRequest("The request body must be a JSON object.");
}

module.exports = { applyBaseHeaders, sendJson, clientIp, originAllowed, readJson, hasNul, BASE_HEADERS };
