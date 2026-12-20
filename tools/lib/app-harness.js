"use strict";
/* Test harness: boots the real API app against a real database and gives tests a tiny cookie-aware HTTP client. */
const http = require("http");
const { load } = require("../../server/config");
const { createDb } = require("../../server/db/pool");
const { createApp } = require("../../server/app");
const migrate = require("../../server/db/migrate");
const { install } = require("../../server/install");
const pw = require("../../server/auth/password");
const grants = require("../../server/db/grants");

const APP_ROLE = "mv_app_test";
function asRole(url, role) { const u = new URL(url); u.username = role; u.password = "test-pw"; return u.toString(); }

const TEST_ENV = {
  NODE_ENV: "test",
  SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  CRON_SECRET: "test-cron-secret-1234567890",
  MV_COOKIE_SECURE: "true",
};
const ADMIN = { email: "admin@example.com", password: "correct horse battery staple 42" };
const silent = { error() {}, log() {}, warn() {} };

/* `db` is the database OWNER (used by tests to set up and to tamper). The application itself always runs as the
   least-privilege role (no superuser, no TRUNCATE, no DDL, guarded tables read-only) — so every API test also proves the
   app works with the permissions it will have in production. */
async function bootApp(databaseUrl, { envExtra = {}, migrateDb = true, installAdmin = true, legacyHash = null, log = silent, clock = null, services = {} } = {}) {
  const db = createDb({ connectionString: databaseUrl, max: 8, log });
  if (migrateDb) await migrate.up(db);
  if (installAdmin) await install(db, { email: ADMIN.email, passwordHash: legacyHash || (await pw.hashPassword(ADMIN.password)) });
  await grants.createRole(db, APP_ROLE, "test-pw"); await grants.applyGrants(db, APP_ROLE);
  const appUrl = asRole(databaseUrl, APP_ROLE);
  const config = load({ ...TEST_ENV, DATABASE_URL: appUrl, ...envExtra });
  if (!config.ok) throw new Error("test config invalid: " + config.problems.join(","));
  const appDb = createDb({ connectionString: appUrl, max: 8, log });
  const app = createApp({ config, db: appDb, log, overrides: services });
  const server = http.createServer((req, res) => app.handle(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { app, db, appDb, config, server, base, close: async () => { await new Promise((r) => server.close(r)); server.closeAllConnections && server.closeAllConnections(); await appDb.close(); await db.close(); } };
}

/** Minimal client: remembers Set-Cookie, sends JSON, returns { status, headers, json, text }. */
function client(base, { headers: defaults = {} } = {}) {
  const jar = {};
  async function request(method, path, { json, headers = {}, rawBody, cookies = true } = {}) {
    const h = { ...defaults, ...headers };
    if (json !== undefined || rawBody !== undefined) h["content-type"] = h["content-type"] || "application/json";
    if (cookies && Object.keys(jar).length) h.cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(base + path, { method, headers: h, body: rawBody !== undefined ? rawBody : json !== undefined ? JSON.stringify(json) : undefined, redirect: "manual" });
    const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of sc) { const [pair] = c.split(";"); const i = pair.indexOf("="); const k = pair.slice(0, i), v = pair.slice(i + 1); if (/Max-Age=0/i.test(c) || v === "") delete jar[k]; else jar[k] = v; }
    const text = await res.text(); let j = null; try { j = JSON.parse(text); } catch (e) { /* not json */ }
    return { status: res.status, headers: res.headers, setCookies: sc, json: j, text };
  }
  return { request, jar, get: (p, o) => request("GET", p, o), post: (p, json, o) => request("POST", p, { json, ...o }), put: (p, json, o) => request("PUT", p, { json, ...o }), del: (p, o) => request("DELETE", p, o) };
}

/** Sign in and return a client that also sends the CSRF token on writes. */
async function adminClient(base, creds = ADMIN) {
  const c = client(base);
  const r = await c.post("/api/v1/admin/auth/login", { email: creds.email, password: creds.password });
  if (r.status !== 200) throw new Error("login failed in test harness: " + r.status + " " + r.text);
  const csrf = r.json.csrfToken, h = { "x-csrf-token": csrf };
  return Object.assign(c, { csrf, login: r, post: (p, json, o = {}) => c.request("POST", p, { json, ...o, headers: { ...h, ...(o.headers || {}) } }), put: (p, json, o = {}) => c.request("PUT", p, { json, ...o, headers: { ...h, ...(o.headers || {}) } }), del: (p, o = {}) => c.request("DELETE", p, { ...o, headers: { ...h, ...(o.headers || {}) } }) });
}

let _hash = null;
/** A signed-in player WITHOUT going through register/login (those are rate limited per IP, and premium tests need many players).
    The session row is real, so the normal cookie + CSRF authentication path is still exercised on every request. */
async function fastUser(t, email, { verified = true, status = "active" } = {}) {
  const { randomToken, sha256 } = require("../../server/util/crypto");
  _hash = _hash || (await pw.hashPassword("player password 12345"));
  const u = await t.db.one("INSERT INTO users (email, password_hash, display_name, email_verified_at, status) VALUES ($1,$2,$3, CASE WHEN $4 THEN now() END, $5) RETURNING id", [email, _hash, email.split("@")[0], verified, status]);
  const token = randomToken(32), csrf = randomToken(24);
  await t.db.query("INSERT INTO user_sessions (user_id, token_hash, csrf_token, expires_at, idle_expires_at) VALUES ($1,$2,$3, now() + interval '1 day', now() + interval '1 day')", [u.id, sha256(token), csrf]);
  const c = client(t.base); c.jar[t.config.userCookieName] = token;
  const h = { "x-csrf-token": csrf };
  return Object.assign(c, { id: u.id, email, csrf, post: (p, json, o = {}) => c.request("POST", p, { json: json === undefined ? {} : json, ...o, headers: { ...h, ...(o.headers || {}) } }), put: (p, json, o = {}) => c.request("PUT", p, { json, ...o, headers: { ...h, ...(o.headers || {}) } }), del: (p, o = {}) => c.request("DELETE", p, { ...o, headers: { ...h, ...(o.headers || {}) } }) });
}
module.exports = { fastUser, APP_ROLE, asRole, bootApp, client, adminClient, ADMIN, TEST_ENV };
