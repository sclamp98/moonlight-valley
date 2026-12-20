"use strict";
/* Player accounts: register/verify/login/reset/delete, Google sign-in (simulated with locally signed tokens), sessions, CSRF,
   enumeration resistance, lockout, admin management. Real PostgreSQL + real HTTP. Google's servers are NOT contacted. */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { startPostgres } = require("./lib/pg-harness");
const { bootApp, adminClient, client, fastUser } = require("./lib/app-harness");

let pg; test.before(async () => { pg = await startPostgres(); }); test.after(async () => { if (pg) await pg.stop(); });
const PW = "a very good passphrase 42";
const tokenFrom = async (t, email, re) => { const m = await t.db.one("SELECT body FROM email_outbox WHERE to_email = $1 ORDER BY id DESC LIMIT 1", [email]); return re.exec(m.body)[1]; };

test("register -> verify email -> login -> me -> logout; tokens work once; no enumeration", async () => {
  const url = await pg.createDatabase("usr"); const t = await bootApp(url); const c = client(t.base);
  const r1 = await c.post("/api/v1/auth/register", { email: "Ann@Example.com", password: PW, displayName: "Ann <b>" });
  assert.equal(r1.status, 200);
  const dup = await c.post("/api/v1/auth/register", { email: "ann@example.com", password: PW });
  assert.deepEqual(dup.json, r1.json, "an existing email gets the identical answer");
  assert.equal((await t.db.one("SELECT count(*)::int AS n FROM users")).n, 1);
  const u = await t.db.one("SELECT * FROM users"); assert.equal(u.email, "ann@example.com"); assert.ok(!u.display_name.includes("<"), "markup stripped from names"); assert.match(u.password_hash, /^\$argon2id\$/); assert.equal(u.email_verified_at, null);
  const token = await tokenFrom(t, "ann@example.com", /#verify=([\w-]+)/);
  assert.equal((await c.post("/api/v1/auth/verify-email", { token: "x".repeat(30) })).status, 400);
  assert.equal((await c.post("/api/v1/auth/verify-email", { token })).status, 200);
  assert.equal((await c.post("/api/v1/auth/verify-email", { token })).status, 400, "a token works once");
  const bad = await c.post("/api/v1/auth/login", { email: "ann@example.com", password: "wrong wrong wrong" }), unk = await c.post("/api/v1/auth/login", { email: "who@example.com", password: "wrong wrong wrong" });
  assert.equal(bad.status, 401); assert.deepEqual(bad.json.message, unk.json.message);
  const ok = await c.post("/api/v1/auth/login", { email: "ann@example.com", password: PW });
  assert.equal(ok.status, 200); assert.equal(ok.json.user.verified, true); assert.ok(!/password|hash/i.test(ok.text));
  const ck = ok.setCookies[0]; for (const f of ["__Host-mv_user_sid=", "HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) assert.ok(ck.includes(f), f);
  assert.ok(!ck.includes("__Host-mv_admin_sid"), "separate cookie from the admin's");
  assert.equal((await c.get("/api/v1/auth/me")).json.user.email, "ann@example.com");
  assert.equal((await c.post("/api/v1/auth/logout", {})).status, 403, "logout needs the CSRF token");
  const me = (await c.get("/api/v1/auth/me")).json;
  assert.equal((await c.post("/api/v1/auth/logout", {}, { headers: { "x-csrf-token": me.csrfToken } })).status, 200);
  assert.equal((await c.get("/api/v1/auth/me")).status, 401);
  const noCookie = await client(t.base).get("/api/v1/auth/me"); assert.equal(noCookie.status, 401);
  // a player session is not an admin session, and vice-versa
  const copied = ok.setCookies[0].split(";")[0];
  assert.equal((await client(t.base).request("GET", "/api/v1/admin/overview", { headers: { cookie: copied }, cookies: false })).status, 401, "player cookie never opens admin routes");
  await t.close();
});

test("registration validation, password policy, closed registration, per-IP limit", async () => {
  const t = await bootApp(await pg.createDatabase("usr2")); const c = client(t.base);
  for (const b of [{ email: "nope", password: PW }, { email: "a@b", password: PW }, { email: "a@example.com", password: "short" }, { email: "a@example.com" }, { email: 5, password: PW }]) assert.ok([400, 422].includes((await c.post("/api/v1/auth/register", b)).status), JSON.stringify(b));
  const a = await adminClient(t.base); await a.put("/api/v1/admin/settings", { values: { "users.registration_open": false } }); t.app.services.settings.invalidate();
  assert.equal((await c.post("/api/v1/auth/register", { email: "z@example.com", password: PW })).status, 403);
  await a.put("/api/v1/admin/settings", { values: { "users.registration_open": true } }); t.app.services.settings.invalidate();
  let last; for (let i = 0; i < 7; i++) last = await c.post("/api/v1/auth/register", { email: `u${i}@example.com`, password: PW }); assert.equal(last.status, 429);
  await t.close();
});

test("login lockout, session cap, password reset revokes sessions, change password, delete account", async () => {
  const t = await bootApp(await pg.createDatabase("usr3"));
  const u = await fastUser(t, "bo@example.com");
  await t.app.services.settings.update({ "users.login_lockout_threshold": 3 }, { actor: "t" });
  const c = client(t.base);
  for (let i = 0; i < 3; i++) assert.equal((await c.post("/api/v1/auth/login", { email: "bo@example.com", password: "nope nope nope " + i })).status, 401);
  const locked = await c.post("/api/v1/auth/login", { email: "bo@example.com", password: "player password 12345" }); assert.equal(locked.status, 429); assert.equal(locked.json.error, "locked");
  await t.db.query("UPDATE users SET locked_until = NULL, failed_login_count = 0"); await t.db.query("DELETE FROM rate_limits");

  await t.app.services.settings.update({ "users.max_sessions": 2 }, { actor: "t" });
  const s = []; for (let i = 0; i < 3; i++) { const cc = client(t.base); assert.equal((await cc.post("/api/v1/auth/login", { email: "bo@example.com", password: "player password 12345" })).status, 200); s.push(cc); }
  assert.equal((await s[0].get("/api/v1/auth/me")).status, 401, "oldest session revoked by the cap"); assert.equal((await s[2].get("/api/v1/auth/me")).status, 200);

  await c.post("/api/v1/auth/forgot-password", { email: "bo@example.com" }); await c.post("/api/v1/auth/forgot-password", { email: "ghost@example.com" });
  assert.equal((await t.db.one("SELECT count(*)::int AS n FROM email_outbox WHERE to_email = 'ghost@example.com'")).n, 0, "no mail for unknown addresses");
  const rt = await tokenFrom(t, "bo@example.com", /#reset=([\w-]+)/);
  assert.equal((await c.post("/api/v1/auth/reset-password", { token: rt, password: "short" })).status, 400);
  assert.equal((await c.post("/api/v1/auth/reset-password", { token: rt, password: "brand new passphrase 99" })).status, 200);
  assert.equal((await c.post("/api/v1/auth/reset-password", { token: rt, password: "another passphrase 100" })).status, 400, "reset link works once");
  assert.equal((await s[2].get("/api/v1/auth/me")).status, 401, "a reset revokes every session");
  await t.db.query("DELETE FROM rate_limits");
  const n = client(t.base); const li = await n.post("/api/v1/auth/login", { email: "bo@example.com", password: "brand new passphrase 99" }); assert.equal(li.status, 200);
  const h = { "x-csrf-token": li.json.csrfToken };
  assert.equal((await n.post("/api/v1/auth/change-password", { currentPassword: "wrong", newPassword: "yet another passphrase 7" }, { headers: h })).status, 403);
  assert.equal((await n.post("/api/v1/auth/change-password", { currentPassword: "brand new passphrase 99", newPassword: "yet another passphrase 7" }, { headers: h })).status, 200);
  assert.equal((await n.post("/api/v1/auth/delete-account", { password: "nope" }, { headers: h })).status, 403);
  assert.equal((await n.post("/api/v1/auth/delete-account", { password: "yet another passphrase 7" }, { headers: h })).status, 200);
  const d = await t.db.one("SELECT status, email, password_hash FROM users WHERE id = $1", [u.id]); assert.equal(d.status, "deleted"); assert.match(d.email, /@deleted\.invalid$/); assert.equal(d.password_hash, null);
  await t.db.query("DELETE FROM rate_limits"); assert.equal((await c.post("/api/v1/auth/login", { email: "bo@example.com", password: "yet another passphrase 7" })).status, 401, "a deleted account cannot sign in");
  await t.close();
});

test("player CSRF + origin: writes need the session token and a same-origin request", async () => {
  const t = await bootApp(await pg.createDatabase("usr4")); const u = await fastUser(t, "cy@example.com");
  const raw = (extra) => u.request("POST", "/api/v1/premium/leave", { json: {}, headers: extra });
  assert.equal((await raw({})).status, 403, "no CSRF token"); assert.equal((await raw({ "x-csrf-token": "wrong" })).status, 403);
  assert.equal((await u.post("/api/v1/premium/leave", {}, { headers: { origin: "https://evil.example" } })).status, 403, "cross-site origin");
  assert.equal((await u.post("/api/v1/premium/leave", {}, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await u.post("/api/v1/premium/leave", {})).status, 200);
  await t.close();
});

test("Google sign-in: valid token creates/links an account; forged, expired, wrong-audience and unverified tokens are refused (simulated Google)", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const { createGoogle } = require("../server/services/integrations");
  const sign = (payload, { key = privateKey, kid = "k1", alg = "RS256" } = {}) => { const h = Buffer.from(JSON.stringify({ alg, kid, typ: "JWT" })).toString("base64url"), p = Buffer.from(JSON.stringify(payload)).toString("base64url"); const s = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), key).toString("base64url"); return `${h}.${p}.${s}`; };
  const fetchStub = async () => ({ ok: true, json: async () => ({ keys: [jwk] }) });
  const cfg = { google: { clientIds: ["client-1"] } };
  const t = await bootApp(await pg.createDatabase("usr5"), { envExtra: { GOOGLE_CLIENT_ID: "client-1" }, services: { google: createGoogle({ config: cfg, fetchImpl: fetchStub }) } });
  const now = Math.floor(Date.now() / 1000), base = { iss: "https://accounts.google.com", aud: "client-1", sub: "g-123", email: "Gina@Example.com", email_verified: true, name: "Gina", exp: now + 600 };
  const c = client(t.base); const post = (tok) => c.post("/api/v1/auth/google", { idToken: tok });
  const ok = await post(sign(base)); assert.equal(ok.status, 200); assert.equal(ok.json.user.verified, true); assert.equal(ok.json.user.email, "gina@example.com");
  assert.equal((await t.db.one("SELECT count(*)::int AS n FROM users WHERE google_sub = 'g-123'")).n, 1);
  assert.equal((await post(sign(base))).status, 200); assert.equal((await t.db.one("SELECT count(*)::int AS n FROM users")).n, 1, "signing in again does not duplicate");
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  for (const [name, tok] of [["forged signature", sign(base, { key: other })], ["expired", sign({ ...base, exp: now - 3600 })], ["wrong audience", sign({ ...base, aud: "evil-client" })], ["wrong issuer", sign({ ...base, iss: "https://evil.example" })],
    ["alg none", `${Buffer.from('{"alg":"none","kid":"k1"}').toString("base64url")}.${Buffer.from(JSON.stringify(base)).toString("base64url")}.`], ["unknown kid", sign(base, { kid: "zzz" })], ["garbage", "a.b.c"]]) assert.equal((await post(tok)).status, 401, name);
  assert.equal((await post(sign({ ...base, sub: "g-9", email: "x@example.com", email_verified: false }))).status, 401, "unverified Google email refused");
  // existing password account with the same verified email gets linked, not duplicated
  await fastUser(t, "link@example.com", { verified: false });
  assert.equal((await post(sign({ ...base, sub: "g-777", email: "link@example.com" }))).status, 200);
  const linked = await t.db.one("SELECT google_sub, email_verified_at FROM users WHERE email = 'link@example.com'"); assert.equal(linked.google_sub, "g-777"); assert.ok(linked.email_verified_at);
  await t.close();
});

test("admin user management: list/search, suspend kills sessions, verify, revoke; admin only", async () => {
  const t = await bootApp(await pg.createDatabase("usr6")); const a = await adminClient(t.base);
  const u = await fastUser(t, "dee@example.com", { verified: false }); await fastUser(t, "eli@example.com");
  assert.equal((await client(t.base).get("/api/v1/admin/users")).status, 401);
  const l = await a.get("/api/v1/admin/users?q=DEE"); assert.equal(l.json.total, 1); assert.ok(!/password_hash|\$argon2/.test(l.text), "no hashes in admin lists");
  assert.equal((await a.get("/api/v1/admin/users?q=%25")).json.total, 0);
  const d = await a.get("/api/v1/admin/users/" + u.id); assert.equal(d.status, 200); assert.equal(d.json.user.verified, false);
  assert.equal((await a.post(`/api/v1/admin/users/${u.id}/verify-email`, {})).status, 200);
  assert.equal((await u.get("/api/v1/auth/me")).json.user.verified, true);
  assert.equal((await a.post(`/api/v1/admin/users/${u.id}/status`, { status: "suspended", reason: "abuse" })).status, 200);
  assert.equal((await u.get("/api/v1/auth/me")).status, 401, "suspension revokes sessions immediately");
  assert.equal((await client(t.base).post("/api/v1/auth/login", { email: "dee@example.com", password: "player password 12345" })).status, 403);
  assert.equal((await a.post(`/api/v1/admin/users/${u.id}/status`, { status: "active" })).status, 200);
  assert.equal((await a.post(`/api/v1/admin/users/${u.id}/status`, { status: "deleted" })).status, 422);
  assert.equal((await a.post("/api/v1/admin/users/00000000-0000-4000-8000-000000000000/status", { status: "active" })).status, 404);
  const audit = await t.db.rows("SELECT action FROM audit_logs WHERE action LIKE 'admin.user.%'"); assert.ok(audit.length >= 3);
  await t.close();
});
