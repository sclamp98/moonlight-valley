"use strict";
/* Moonlight Valley — the single Admin account (Vercel Node functions).

   Design: exactly one admin "account" — there is no user table, no registration, no way to create a second
   admin. The password lives only as a salted scrypt hash in an environment variable (MV_ADMIN_PASSWORD_HASH,
   generated once with tools/hash_admin_password.js — the plaintext password is never stored anywhere, including
   here). A correct password gets a signed, expiring session token (HMAC-SHA256 with MV_ADMIN_SESSION_SECRET —
   a *different* secret from MV_ROOM_SECRET on purpose, so leaking one never leaks the other) set as an
   httpOnly, Secure, SameSite=Strict cookie. The token is opaque and self-verifying (like the Ably TokenRequest
   signing in api/_mv.js): the server never stores sessions, so there's nothing to clean up and no database row
   that could leak a session to the wrong place. Every admin-only endpoint calls isAdmin(req) itself — a
   frontend "I'm the admin" flag is never trusted (api/library-save.js / api/library-delete.js check this
   server-side, not the page that called them). */
const crypto = require("crypto");
const SESSION_TTL_MS = 8 * 3600 * 1000;      // sign in again after 8 hours
const COOKIE = "mv_admin";

function cfg() {
  const hash = String(process.env.MV_ADMIN_PASSWORD_HASH || "").trim();
  const secret = process.env.MV_ADMIN_SESSION_SECRET || "";
  const m = /^([0-9a-f]{16,64}):([0-9a-f]{32,256})$/i.exec(hash);
  if (!m || secret.length < 24) return null;
  return { saltHex: m[1], hashHex: m[2], secret };
}

function verifyPassword(password, c) {
  if (!c || typeof password !== "string" || !password || password.length > 200) return false;
  try {
    const salt = Buffer.from(c.saltHex, "hex"), want = Buffer.from(c.hashHex, "hex");
    const got = crypto.scryptSync(password, salt, want.length);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch (e) { return false; }
}

function signSession(secret, now = Date.now()) {
  const exp = now + SESSION_TTL_MS, nonce = crypto.randomBytes(9).toString("base64url");
  const mac = crypto.createHmac("sha256", secret).update(`admin:${exp}:${nonce}`).digest("base64url");
  return `${exp}.${nonce}.${mac}`;
}
function verifySession(token, secret, now = Date.now()) {
  if (typeof token !== "string") return false;
  const m = /^(\d+)\.([A-Za-z0-9_-]{8,24})\.([A-Za-z0-9_-]{20,64})$/.exec(token);
  if (!m) return false;
  const exp = +m[1]; if (!(exp > now)) return false;
  const want = crypto.createHmac("sha256", secret).update(`admin:${exp}:${m[2]}`).digest("base64url");
  const a = Buffer.from(m[3]), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(req) {
  const h = (req.headers && req.headers.cookie) || "", out = {};
  for (const part of h.split(";")) { const i = part.indexOf("="); if (i < 0) continue; const k = part.slice(0, i).trim(); if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
// Secure cookies are still set over plain http on localhost/127.0.0.1 (browsers treat those as "potentially
// trustworthy" even without TLS), which is what the local dev/test server (tools/dev_api.js) runs on.
function setSessionCookie(res, token) { res.setHeader("Set-Cookie", `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`); }
function clearSessionCookie(res) { res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`); }
function isAdmin(req) { const c = cfg(); if (!c) return false; return verifySession(parseCookies(req)[COOKIE], c.secret); }

module.exports = { cfg, verifyPassword, signSession, verifySession, parseCookies, setSessionCookie, clearSessionCookie, isAdmin, COOKIE, SESSION_TTL_MS };
