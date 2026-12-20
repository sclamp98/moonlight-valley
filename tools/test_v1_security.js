"use strict";
/* Phase 0 — API security: authentication, sessions, CSRF, origin checks, rate limiting, lockout, error hygiene,
   settings, audit. Real HTTP requests against the real app on a REAL PostgreSQL server (local, not Neon). */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { startPostgres } = require("./lib/pg-harness");
const { bootApp, client, adminClient, ADMIN } = require("./lib/app-harness");
const pw = require("../server/auth/password");

let pg;
test.before(async () => { pg = await startPostgres(); });
test.after(async () => { if (pg) await pg.stop(); });

async function fresh(opts) { const url = await pg.createDatabase("sec"); return bootApp(url, opts); }
const LOGIN = "/api/v1/admin/auth/login";

test("health is public, minimal and leaks nothing", async () => {
  const t = await fresh(); const c = client(t.base);
  const r = await c.get("/api/v1/health");
  assert.equal(r.status, 200); assert.deepEqual(r.json, { ok: true });
  assert.equal(r.headers.get("access-control-allow-origin"), null, "no CORS headers, ever");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.match(r.headers.get("content-security-policy"), /default-src 'none'/);
  assert.ok(r.headers.get("x-request-id"));
  await t.close();
});

test("login: success sets a hardened cookie and returns a CSRF token; the password is never echoed", async () => {
  const t = await fresh(); const c = client(t.base);
  const r = await c.post(LOGIN, ADMIN);
  assert.equal(r.status, 200); assert.equal(r.json.ok, true); assert.equal(r.json.admin.email, ADMIN.email);
  assert.ok(r.json.csrfToken && r.json.csrfToken.length >= 24);
  assert.equal(r.setCookies.length, 1);
  const cookie = r.setCookies[0];
  assert.match(cookie, /^__Host-mv_admin_sid=/);
  for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) assert.ok(cookie.includes(flag), `cookie has ${flag}`);
  assert.ok(!/Domain=/i.test(cookie), "no Domain attribute (required for the __Host- prefix)");
  assert.ok(!r.text.includes(ADMIN.password) && !/password_hash|\$argon2/.test(r.text));
  // the raw token is not stored, only its hash
  const token = cookie.split(";")[0].split("=")[1];
  const row = await t.db.one("SELECT token_hash FROM admin_sessions");
  assert.ok(!Buffer.from(row.token_hash).toString("utf8").includes(token));
  assert.equal(Buffer.from(row.token_hash).length, 32);
  await t.close();
});

test("login: wrong password and unknown email are indistinguishable; both audited; neither logs the password", async () => {
  const t = await fresh(); const c = client(t.base);
  const bad = await c.post(LOGIN, { email: ADMIN.email, password: "totally wrong password" });
  const unk = await c.post(LOGIN, { email: "nobody@example.com", password: "totally wrong password" });
  assert.equal(bad.status, 401); assert.equal(unk.status, 401);
  assert.equal(bad.json.error, "invalid_credentials"); assert.equal(bad.json.message, unk.json.message);
  assert.equal(bad.setCookies.length, 0);
  const logs = await t.db.rows("SELECT outcome, meta, ip_hash, actor_id FROM audit_logs WHERE action = 'admin.login' ORDER BY id");
  assert.equal(logs.length, 2); assert.ok(logs.every((l) => l.outcome === "failure"));
  assert.ok(logs.every((l) => !JSON.stringify(l).includes("wrong password")));
  assert.ok(logs.every((l) => /^[0-9a-f]{32}$/.test(l.ip_hash)), "IP stored only as a keyed hash");
  assert.ok(!JSON.stringify(logs).includes("127.0.0.1"), "raw IP never stored");
  await t.close();
});

test("login: input validation (missing fields, wrong types, oversize, bad JSON, wrong content-type)", async () => {
  const t = await fresh(); const c = client(t.base);
  assert.equal((await c.post(LOGIN, {})).status, 400);
  assert.equal((await c.post(LOGIN, { email: 5, password: {} })).status, 400);
  assert.equal((await c.post(LOGIN, { email: ADMIN.email, password: "x".repeat(300) })).status, 400);
  assert.equal((await c.request("POST", LOGIN, { rawBody: "{not json" })).status, 400);
  assert.equal((await c.request("POST", LOGIN, { rawBody: "[1,2]" })).status, 400);
  assert.equal((await c.request("POST", LOGIN, { rawBody: JSON.stringify({ email: "a@b.co", password: "x".repeat(10000) }) })).status, 413);
  assert.equal((await c.request("POST", LOGIN, { rawBody: "email=a", headers: { "content-type": "application/x-www-form-urlencoded" } })).status, 415);
  assert.equal((await c.request("POST", LOGIN, { rawBody: "email=a", headers: { "content-type": "text/plain" } })).status, 415);
  await t.close();
});

test("login: per-IP rate limit (8/min) answers 429 with Retry-After", async () => {
  const t = await fresh(); const c = client(t.base);
  const codes = []; let last;
  for (let i = 0; i < 10; i++) { last = await c.post(LOGIN, { email: "nobody@example.com", password: "wrong wrong wrong" }); codes.push(last.status); }
  assert.deepEqual(codes.slice(0, 8), Array(8).fill(401));
  assert.deepEqual(codes.slice(8), [429, 429]);
  assert.ok(+last.headers.get("retry-after") >= 1);
  // even the correct password is refused while limited
  assert.equal((await c.post(LOGIN, ADMIN)).status, 429);
  await t.close();
});

test("login: lockout after repeated failures blocks even the right password, then expires", async () => {
  const t = await fresh();
  await t.app.services.settings.update({ "security.admin_lockout_threshold": 3 }, { actor: "test" });
  // different "clients" so the per-IP limiter does not interfere: vary the IP via a trusted-proxy-less path by resetting the limiter between tries
  const c = client(t.base);
  for (let i = 0; i < 3; i++) { assert.equal((await c.post(LOGIN, { email: ADMIN.email, password: "wrong wrong wrong " + i })).status, 401); }
  const locked = await c.post(LOGIN, ADMIN);
  assert.equal(locked.status, 429); assert.equal(locked.json.error, "locked");
  assert.ok(+locked.headers.get("retry-after") > 0);
  assert.equal(locked.setCookies.length, 0);
  assert.ok((await t.db.one("SELECT locked_until FROM admin_users")).locked_until);
  await t.db.query("UPDATE admin_users SET locked_until = now() - interval '1 second'");
  await t.db.query("DELETE FROM rate_limits");
  assert.equal((await c.post(LOGIN, ADMIN)).status, 200, "after the lock expires the right password works");
  assert.equal((await t.db.one("SELECT failed_login_count FROM admin_users")).failed_login_count, 0, "a successful login resets the counter");
  await t.close();
});

test("legacy MV_ADMIN_PASSWORD_HASH keeps working and is upgraded to argon2id on first login", async () => {
  const crypto2 = require("crypto");
  const salt = crypto2.randomBytes(16), legacyPw = "the old admin password!";
  const legacy = pw.importLegacyHash(`${salt.toString("hex")}:${crypto2.scryptSync(legacyPw, salt, 64).toString("hex")}`);   // exactly how api/_admin.js / tools/hash_admin_password.js made it
  assert.match(legacy, /^legacy-scrypt\$/);
  const t = await fresh({ legacyHash: legacy });
  assert.match((await t.db.one("SELECT password_hash FROM admin_users")).password_hash, /^legacy-scrypt\$/);
  const c = client(t.base);
  assert.equal((await c.post(LOGIN, { email: ADMIN.email, password: "wrong password here" })).status, 401);
  assert.equal((await c.post(LOGIN, { email: ADMIN.email, password: legacyPw })).status, 200);
  assert.match((await t.db.one("SELECT password_hash FROM admin_users")).password_hash, /^\$argon2id\$/, "upgraded");
  const c2 = client(t.base);
  assert.equal((await c2.post(LOGIN, { email: ADMIN.email, password: legacyPw })).status, 200, "still works after the upgrade");
  await t.close();
});

test("EVERY admin route refuses unauthenticated requests (checked from the live route table)", async () => {
  const t = await fresh(); const c = client(t.base);
  const adminRoutes = t.app.routes.filter((r) => r.opts.auth === "admin");
  assert.ok(adminRoutes.length >= 7, "route table includes the admin routes");
  for (const r of adminRoutes) {
    const p = "/api/v1" + r.pattern.replace(/:id/g, "00000000-0000-0000-0000-000000000000");
    const res = await c.request(r.method, p, { json: r.method === "GET" || r.method === "DELETE" ? undefined : {} });
    assert.equal(res.status, 401, `${r.method} ${r.pattern} must be 401 without a session, got ${res.status}`);
  }
  // a forged / malformed / empty cookie is no better
  for (const cookie of ["__Host-mv_admin_sid=", "__Host-mv_admin_sid=" + "a".repeat(43), "__Host-mv_admin_sid=%E0%A4%A", "mv_admin=anything"]) {
    assert.equal((await c.request("GET", "/api/v1/admin/auth/me", { headers: { cookie }, cookies: false })).status, 401);
  }
  await t.close();
});

test("CSRF: state-changing admin requests need the session's token; origin checks block cross-site", async () => {
  const t = await fresh(); const a = await adminClient(t.base);
  const body = { values: { "premium.capacity": 4 } };
  const noToken = await a.request("PUT", "/api/v1/admin/settings", { json: body });
  assert.equal(noToken.status, 403); assert.equal(noToken.json.error, "csrf");
  assert.equal((await a.request("PUT", "/api/v1/admin/settings", { json: body, headers: { "x-csrf-token": "wrong" } })).status, 403);
  assert.equal((await a.put("/api/v1/admin/settings", body)).status, 200);
  // cross-site origin, with a perfectly valid session and token, is refused before anything runs
  const evil = await a.put("/api/v1/admin/settings", { values: { "premium.capacity": 9 } }, { headers: { origin: "https://evil.example" } });
  assert.equal(evil.status, 403); assert.equal(evil.json.error, "origin");
  assert.equal((await a.put("/api/v1/admin/settings", body, { headers: { origin: "null" } })).status, 403);
  assert.equal((await a.put("/api/v1/admin/settings", body, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await a.put("/api/v1/admin/settings", body, { headers: { "sec-fetch-site": "same-site" } })).status, 403, "sibling subdomains are not trusted either");
  assert.equal((await a.put("/api/v1/admin/settings", body, { headers: { origin: t.base } })).status, 200, "same-origin passes");
  assert.equal((await t.app.services.settings.get("premium.capacity")), 4, "none of the refused requests changed anything");
  // login also refuses a cross-site origin
  assert.equal((await client(t.base).post(LOGIN, ADMIN, { headers: { origin: "https://evil.example" } })).status, 403);
  await t.close();
});

test("methods and CORS: wrong method 405, unknown route 404, OPTIONS gives no CORS grant", async () => {
  const t = await fresh(); const c = client(t.base);
  assert.equal((await c.get(LOGIN)).status, 405);
  assert.equal((await c.post("/api/v1/health", {})).status, 405);
  assert.equal((await c.get("/api/v1/nope")).status, 404);
  assert.equal((await c.get("/api/v1/admin/auth/%ZZ")).status, 404);
  const pre = await c.request("OPTIONS", LOGIN, { headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
  assert.equal(pre.status, 204); assert.equal(pre.headers.get("access-control-allow-origin"), null); assert.equal(pre.headers.get("access-control-allow-credentials"), null);
  await t.close();
});

test("sessions: logout revokes server-side (a copied cookie stops working), idle and absolute expiry are enforced", async () => {
  const t = await fresh(); const a = await adminClient(t.base);
  const copied = Object.entries(a.jar).map(([k, v]) => `${k}=${v}`).join("; ");
  assert.equal((await a.get("/api/v1/admin/auth/me")).status, 200);
  const out = await a.post("/api/v1/admin/auth/logout", {});
  assert.equal(out.status, 200); assert.match(out.setCookies[0], /Max-Age=0/);
  const replay = await client(t.base).request("GET", "/api/v1/admin/auth/me", { headers: { cookie: copied }, cookies: false });
  assert.equal(replay.status, 401, "revoked on the server, not just cleared in the browser");

  const b = await adminClient(t.base);
  await t.db.query("UPDATE admin_sessions SET idle_expires_at = now() - interval '1 second' WHERE revoked_at IS NULL");
  assert.equal((await b.get("/api/v1/admin/auth/me")).status, 401, "idle timeout");
  const c2 = await adminClient(t.base);
  await t.db.query("UPDATE admin_sessions SET expires_at = now() - interval '1 second' WHERE revoked_at IS NULL");
  assert.equal((await c2.get("/api/v1/admin/auth/me")).status, 401, "absolute lifetime");
  await t.close();
});

test("sessions: the idle timeout slides with activity; concurrent sessions are capped (oldest revoked)", async () => {
  const t = await fresh();
  await t.app.services.settings.update({ "security.admin_max_sessions": 2 }, { actor: "test" });
  await t.db.query("DELETE FROM rate_limits");
  const s1 = await adminClient(t.base); const s2 = await adminClient(t.base); const s3 = await adminClient(t.base);
  assert.equal((await s1.get("/api/v1/admin/auth/me")).status, 401, "oldest session was revoked by the limit");
  assert.equal((await s2.get("/api/v1/admin/auth/me")).status, 200);
  assert.equal((await s3.get("/api/v1/admin/auth/me")).status, 200);
  const before = (await t.db.one("SELECT idle_expires_at FROM admin_sessions WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 1")).idle_expires_at;
  await t.db.query("UPDATE admin_sessions SET last_seen_at = now() - interval '5 minutes', idle_expires_at = now() + interval '1 minute' WHERE revoked_at IS NULL");
  await s3.get("/api/v1/admin/auth/me");
  const after = (await t.db.one("SELECT idle_expires_at FROM admin_sessions WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 1")).idle_expires_at;
  assert.ok(new Date(after) > new Date(Date.now() + 20 * 60 * 1000), "idle expiry was pushed out by activity");
  assert.ok(before);
  await t.close();
});

test("security views: list and revoke sessions, read the audit log, integrity report", async () => {
  const t = await fresh(); const a = await adminClient(t.base); await t.db.query("DELETE FROM rate_limits");
  const b = await adminClient(t.base);
  const list = await a.get("/api/v1/admin/security/sessions");
  assert.equal(list.status, 200); assert.equal(list.json.sessions.length, 2); assert.equal(list.json.sessions.filter((s) => s.current).length, 1);
  assert.ok(list.json.sessions.every((s) => !("token" in s) && !("tokenHash" in s) && !("csrfToken" in s)), "no secrets in the session list");
  const other = list.json.sessions.find((s) => !s.current);
  assert.equal((await a.del("/api/v1/admin/security/sessions/" + other.id)).status, 200);
  assert.equal((await b.get("/api/v1/admin/auth/me")).status, 401, "the revoked session is dead");
  assert.equal((await a.del("/api/v1/admin/security/sessions/not-a-uuid")).status, 400);
  assert.equal((await a.del("/api/v1/admin/security/sessions/00000000-0000-0000-0000-000000000000")).status, 404);

  const audit = await a.get("/api/v1/admin/security/audit?limit=3");
  assert.equal(audit.status, 200); assert.equal(audit.json.entries.length, 3); assert.ok(audit.json.next);
  const page2 = await a.get("/api/v1/admin/security/audit?limit=3&before=" + audit.json.next);
  assert.ok(page2.json.entries.every((e) => +e.id < +audit.json.next));
  const logins = await a.get("/api/v1/admin/security/audit?action=admin.login&outcome=success");
  assert.ok(logins.json.entries.length >= 2 && logins.json.entries.every((e) => e.action === "admin.login" && e.outcome === "success"));
  assert.equal((await a.get("/api/v1/admin/security/audit?before=abc")).status, 400);
  assert.ok(!JSON.stringify(audit.json).includes(ADMIN.password));

  const integ = await a.get("/api/v1/admin/security/integrity");
  assert.equal(integ.status, 200); assert.equal(integ.json.ok, true);
  assert.ok(integ.json.checks.some((c) => c.name === "exactly one administrator" && c.ok));
  await t.close();
});

test("fail-closed: a database that is not installed (or has two admins) answers 503 on login and admin routes", async () => {
  const t = await fresh({ installAdmin: false });
  const c = client(t.base);
  const r = await c.post(LOGIN, ADMIN);
  assert.equal(r.status, 503); assert.equal(r.json.error, "not_installed");
  assert.ok(!/admin_users|installation record|schema|migration|postgres/i.test(r.text), "no internals in the message");
  assert.equal((await c.get("/api/v1/health")).status, 200, "health still answers");
  await t.close();

  const u = await fresh();                                    // installed, then tampered with: second admin sneaks in with the guard index dropped
  await u.db.query("DROP INDEX admin_users_single_row");
  await u.db.query("INSERT INTO admin_users (email, password_hash) SELECT 'second@example.com', password_hash FROM admin_users");
  u.app.services.installState.invalidate();
  assert.equal((await client(u.base).post(LOGIN, ADMIN)).status, 503, "two admins -> nobody can sign in");
  await u.close();

  const w = await fresh({ migrateDb: false, installAdmin: false });   // schema missing entirely
  assert.equal((await client(w.base).post(LOGIN, ADMIN)).status, 503);
  await w.close();
});

test("errors never leak internals; a database outage is a clean 503; misconfiguration is a generic 503", async () => {
  const t = await fresh(); const a = await adminClient(t.base);
  const orig = t.app.services.settings.describe;
  t.app.services.settings.describe = async () => { throw new Error("connect to db.internal.example:5432 password=hunter2 at /var/task/server/x.js:12"); };
  const r = await a.get("/api/v1/admin/settings");
  assert.equal(r.status, 500); assert.equal(r.json.error, "server_error");
  assert.ok(!/hunter2|internal|\/var\/task|\.js:/.test(r.text), "no message, path or secret in the response");
  assert.ok(r.json.requestId && r.json.requestId === r.headers.get("x-request-id"));
  t.app.services.settings.describe = async () => { const e = new Error("refused"); e.code = "ECONNREFUSED"; throw e; };
  const o = await a.get("/api/v1/admin/settings");
  assert.equal(o.status, 503); assert.equal(o.json.error, "unavailable"); assert.equal(o.headers.get("retry-after"), "5");
  t.app.services.settings.describe = orig;
  await t.close();

  const { load } = require("../server/config");
  const { createApp } = require("../server/app");
  const logged = []; const cfg = load({ NODE_ENV: "test" });
  assert.equal(cfg.ok, false); assert.deepEqual(cfg.problems.sort(), ["DATABASE_URL", "SECRETS_ENCRYPTION_KEY"]);
  const bad = createApp({ config: cfg, db: { query: async () => { throw new Error("x"); } }, log: { error: (...x) => logged.push(x.join(" ")), log() {} } });
  const http = require("http"); const s = http.createServer((q, p) => bad.handle(q, p)); await new Promise((r2) => s.listen(0, "127.0.0.1", r2));
  const res = await client("http://127.0.0.1:" + s.address().port).get("/api/v1/health");
  s.close();
  assert.equal(res.status, 503); assert.equal(res.json.error, "not_configured");
  assert.ok(!/DATABASE_URL|SECRETS/.test(res.text), "variable names are logged server-side, never sent to the client");
  assert.ok(logged.join(" ").includes("DATABASE_URL"), "…but the operator can see what is missing in the log");
});

test("settings: approved defaults, validation (strict types, ranges, cross-field), atomic updates, reset, audit", async () => {
  const t = await fresh(); const a = await adminClient(t.base);
  const list = (await a.get("/api/v1/admin/settings")).json.settings, val = (k) => list.find((s) => s.key === k).value;
  assert.equal(val("premium.ads_required"), 3); assert.equal(val("premium.access_minutes"), 60); assert.equal(val("premium.capacity"), 5);
  assert.equal(val("premium.queue_enabled"), true);
  assert.equal(val("premium.requires_verified_account"), true);
  assert.ok(list.every((s) => s.overridden === false) && list.length >= 25);
  assert.ok(list.every((s) => s.label && s.type), "dashboard-ready metadata");

  const put = (values) => a.put("/api/v1/admin/settings", { values });
  assert.equal((await put({ "premium.capacity": 7, "premium.access_minutes": 45 })).status, 200);
  assert.equal(await t.app.services.settings.get("premium.capacity"), 7);
  for (const bad of [{ "premium.capacity": "7" }, { "premium.capacity": 7.5 }, { "premium.capacity": 0 }, { "premium.capacity": 101 }, { "premium.queue_enabled": "yes" }, { "premium.capacity": null }, { "nope.setting": 1 }, { "premium.capacity": true }]) {
    const r = await put(bad); assert.equal(r.status, 422, JSON.stringify(bad)); assert.ok(Array.isArray(r.json.details) && r.json.details.length);
  }
  // cross-field rules, and a failing batch changes NOTHING (atomic)
  const x = await put({ "premium.reservation_ad_window_s": 900, "premium.reservation_ad_window_max_s": 600 });
  assert.equal(x.status, 422); assert.match(JSON.stringify(x.json.details), /cannot be longer/);
  assert.equal((await put({ "premium.queue_heartbeat_s": 60, "premium.queue_heartbeat_grace_s": 90 })).status, 422, "grace must be >= 2x interval");
  assert.equal((await put({ "premium.capacity": 9, "premium.ad_max_attempts": 2 })).status, 422, "consecutive failures (3) > attempts (2)");
  assert.equal(await t.app.services.settings.get("premium.capacity"), 7, "the capacity change in the failed batch was rolled back");

  const done = await a.post("/api/v1/admin/settings/reset", { keys: ["premium.capacity"] });
  assert.deepEqual(done.json.reset, ["premium.capacity"]);
  assert.equal(await t.app.services.settings.get("premium.capacity"), 5);
  assert.equal((await a.post("/api/v1/admin/settings/reset", { keys: ["nope.x"] })).status, 422);
  const audit = await t.db.rows("SELECT action, meta FROM audit_logs WHERE action LIKE 'admin.settings.%' ORDER BY id");
  assert.deepEqual(audit.map((r) => r.action), ["admin.settings.update", "admin.settings.reset"]);
  assert.deepEqual(audit[0].meta.changes.map((c) => c.key).sort(), ["premium.access_minutes", "premium.capacity"]);
  await t.close();
});

test("audit hygiene: sensitive meta keys are redacted before storage", async () => {
  const { audit } = require("../server/audit");
  const t = await fresh();
  await audit(t.db, { actorType: "system", action: "test.redaction", meta: { password: "p", nested: { apiKey: "k", ok: 1 }, token: "t", note: "fine" } });
  const m = (await t.db.one("SELECT meta FROM audit_logs WHERE action = 'test.redaction'")).meta;
  assert.equal(m.password, "[redacted]"); assert.equal(m.nested.apiKey, "[redacted]"); assert.equal(m.token, "[redacted]");
  assert.equal(m.nested.ok, 1); assert.equal(m.note, "fine");
  await t.close();
});

test("cron endpoint: only the exact bearer secret works; maintenance is idempotent and purges old rows", async () => {
  const t = await fresh(); const c = client(t.base);
  assert.equal((await c.get("/api/v1/jobs/maintenance")).status, 401);
  assert.equal((await c.get("/api/v1/jobs/maintenance", { headers: { authorization: "Bearer wrong" } })).status, 401);
  assert.equal((await c.get("/api/v1/jobs/maintenance", { headers: { authorization: "test-cron-secret-1234567890" } })).status, 401, "needs the Bearer prefix");
  await t.db.query("INSERT INTO rate_limits (key, window_start, hits, updated_at) VALUES ('old', now() - interval '3 days', 1, now() - interval '3 days'), ('new', now(), 1, now())");
  const ok = { authorization: "Bearer test-cron-secret-1234567890" };
  const r1 = await c.get("/api/v1/jobs/maintenance", { headers: ok });
  assert.equal(r1.status, 200); assert.equal(r1.json.rateLimitRowsPurged >= 1, true);
  const r2 = await c.post("/api/v1/jobs/maintenance", {}, { headers: ok });
  assert.equal(r2.status, 200); assert.equal(r2.json.rateLimitRowsPurged, 0);
  assert.equal((await t.db.one("SELECT count(*)::int AS n FROM rate_limits WHERE key = 'new'")).n, 1);
  await t.close();
});

test("client IP: forwarding headers are ignored unless the proxy is trusted", async () => {
  const sec = require("../server/http/security");
  const req = (h) => ({ headers: h, socket: { remoteAddress: "10.0.0.9" } });
  assert.equal(sec.clientIp(req({ "x-forwarded-for": "1.2.3.4" }), false), "10.0.0.9", "spoofed header ignored on an untrusted connection");
  assert.equal(sec.clientIp(req({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }), true), "1.2.3.4");
  assert.equal(sec.clientIp(req({ "x-vercel-forwarded-for": "9.9.9.9", "x-forwarded-for": "1.2.3.4" }), true), "9.9.9.9");
  assert.equal(sec.clientIp(req({}), true), "10.0.0.9");
  // and the limiter really keys on it: a spoofed header must not let one client dodge the per-IP limit when untrusted
  const t = await fresh(); const c = client(t.base); let n429 = 0;
  for (let i = 0; i < 10; i++) { const r = await c.post(LOGIN, { email: "x@example.com", password: "wrong wrong wrong" }, { headers: { "x-forwarded-for": `1.1.1.${i}` } }); if (r.status === 429) n429++; }
  assert.equal(n429, 2, "rotating X-Forwarded-For did not evade the limiter");
  await t.close();
});

test("passwords: argon2id by default, policy enforced, malformed stored values never match or throw", async () => {
  assert.equal(pw.argon2Available(), true);
  const h = await pw.hashPassword("a long enough passphrase");
  assert.match(h, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(await pw.verifyPassword(h, "a long enough passphrase"), true);
  assert.equal(await pw.verifyPassword(h, "A long enough passphrase"), false);
  assert.equal(pw.needsRehash(h), false);
  for (const junk of ["", "plain", "$argon2id$garbage", "scrypt$1$1$1$zz$zz", "legacy-scrypt$zz$zz", null, undefined, 5]) assert.equal(await pw.verifyPassword(junk, "x"), false);
  assert.equal(await pw.verifyPassword(h, ""), false); assert.equal(await pw.verifyPassword(h, "x".repeat(201)), false);
  assert.match(pw.checkPasswordPolicy("short"), /at least/); assert.equal(pw.checkPasswordPolicy("twelve chars!"), null);
  assert.equal(pw.importLegacyHash("not a hash"), null);
  // scrypt fallback format verifies too (used only if the native argon2 module can't load on some host)
  const crypto2 = require("crypto"); const salt = crypto2.randomBytes(16);
  const key = crypto2.scryptSync("fallback pass phrase", salt, 64, { N: 32768, r: 8, p: 1, maxmem: 128 * 32768 * 8 * 2 });
  assert.equal(await pw.verifyPassword(`scrypt$32768$8$1$${salt.toString("hex")}$${key.toString("hex")}`, "fallback pass phrase"), true);
  assert.equal(crypto.timingSafeEqual(Buffer.from("a"), Buffer.from("a")), true);
});
