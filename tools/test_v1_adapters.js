"use strict";
/* Phase 0 — adapters & config: the Vercel handler and the standalone Node host serve the same app; the Node host's
   static allowlist never exposes server code; legacy /api/* functions still mount; headers match vercel.json.
   Real HTTP + real PostgreSQL (local). Vercel itself is NOT involved: the Vercel handler is exercised with Vercel-style
   request objects (pre-parsed body), which is a SIMULATION of the platform. */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { startPostgres } = require("./lib/pg-harness");
const { TEST_ENV, ADMIN, client } = require("./lib/app-harness");
const { load } = require("../server/config");
const { resetApp } = require("../server/bootstrap");
const migrate = require("../server/db/migrate");
const { createDb } = require("../server/db/pool");
const { install } = require("../server/install");
const pw = require("../server/auth/password");

let pg, url, env, h;
test.before(async () => {
  pg = await startPostgres(); url = await pg.createDatabase("adp");
  env = { ...TEST_ENV, DATABASE_URL: url };
  const db = createDb({ connectionString: url, max: 2, log: { error() {}, log() {}, warn() {} } });
  await migrate.up(db); await install(db, { email: ADMIN.email, passwordHash: await pw.hashPassword(ADMIN.password) }); await db.close();
  resetApp();
  const { createServer } = require("../server/adapters/node");
  const { server, app } = createServer({ env, log: { error() {}, log() {}, warn() {} } });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  h = { server, app, base: `http://127.0.0.1:${server.address().port}` };
});
test.after(async () => { if (h) { h.server.closeAllConnections(); await new Promise((r) => h.server.close(r)); await h.app.close(); } if (pg) await pg.stop(); resetApp(); });

test("node host: the API works end to end (login, me, logout)", async () => {
  const c = client(h.base);
  assert.equal((await c.get("/api/v1/health")).status, 200);
  const l = await c.post("/api/v1/admin/auth/login", ADMIN); assert.equal(l.status, 200);
  assert.equal((await c.get("/api/v1/admin/auth/me")).json.admin.email, ADMIN.email);
});

test("node host: static allowlist serves the game and never server code, SQL, manifests, docs or dotfiles", async () => {
  const c = client(h.base);
  for (const p of ["/index.html", "/", "/cinema/core.js", "/game.js", "/manifest.webmanifest"]) assert.equal((await c.get(p)).status, 200, p);
  for (const p of ["/server/config.js", "/server/db/migrations/0001_foundation.sql", "/package.json", "/package-lock.json", "/vercel.json", "/.env", "/.env.example", "/.nvmrc",
    "/tools/test_v1_db.js", "/node_modules/pg/package.json", "/docs/ENV.md", "/SECURITY.md", "/api/_admin.js", "/Dockerfile", "/.git/config",
    "/%2e%2e/package.json", "/..%2fpackage.json", "/cinema/../server/config.js", "/server%2Fconfig.js", "/index.html%00.md", "/cinema%5C..%5Cserver%5Cconfig.js"]) {
    const r = await c.get(p);
    assert.ok(r.status === 404 || r.status === 400 || r.status === 403, `${p} must not be served (got ${r.status})`);
    assert.ok(!/DATABASE_URL|CREATE TABLE|"dependencies"/.test(r.text), p + " leaked content");
  }
});

test("node host: static responses carry the vercel.json security headers; sub-path overrides apply", async () => {
  const c = client(h.base);
  const r = await c.get("/index.html");
  assert.match(r.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(r.headers.get("x-frame-options"), "DENY"); assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  const a = await c.get("/arcade-littlejs/index.html");
  if (a.status === 200) assert.equal(a.headers.get("x-frame-options"), "SAMEORIGIN");
  const sw = await c.get("/cinema-sw.js"); assert.equal(sw.status, 200); assert.match(sw.headers.get("cache-control") || "", /no-cache|max-age=0|no-store/);
});

test("node host: legacy /api/* functions are still mounted unchanged and unknown /api paths 404", async () => {
  const c = client(h.base);
  const r = await c.get("/api/admin-whoami"); assert.ok([200, 401, 405, 503].includes(r.status), "legacy whoami responds (it is mounted: its own handler answers) (got " + r.status + ")");
  assert.equal((await c.get("/api/does-not-exist")).status, 404);
  assert.equal((await c.get("/api/_mv")).status, 404, "underscore helper modules are not endpoints");
});

test("node host: Range requests and conditional requests work for static files", async () => {
  const c = client(h.base);
  const full = await c.get("/index.html"); const etag = full.headers.get("etag");
  assert.ok(etag);
  assert.equal((await c.get("/index.html", { headers: { "if-none-match": etag } })).status, 304);
  const part = await c.get("/index.html", { headers: { range: "bytes=0-9" } });
  assert.equal(part.status, 206); assert.equal(part.text.length, 10);
  assert.equal((await c.get("/index.html", { headers: { range: "bytes=99999999-" } })).status, 416);
});

test("vercel handler: gets the same app; Vercel's pre-parsed req.body is honoured (simulated platform)", async () => {
  resetApp();
  process.env.DATABASE_URL = url; Object.assign(process.env, { SECRETS_ENCRYPTION_KEY: env.SECRETS_ENCRYPTION_KEY, CRON_SECRET: env.CRON_SECRET, MV_COOKIE_SECURE: "true", VERCEL: "1" });
  try {
    const handler = require("../api/v1");
    const s = http.createServer((req, res) => {
      // Vercel's Node runtime parses JSON before the function runs and leaves the stream consumed.
      const chunks = []; req.on("data", (d) => chunks.push(d)); req.on("end", () => {
        try { req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined; } catch (e) { req.body = undefined; }
        req.removeAllListeners("data"); handler(req, res);
      });
    });
    await new Promise((r) => s.listen(0, "127.0.0.1", r));
    const c = client(`http://127.0.0.1:${s.address().port}`);
    assert.equal((await c.get("/api/v1/health")).status, 200);
    const l = await c.post("/api/v1/admin/auth/login", ADMIN, { headers: { "x-forwarded-for": "203.0.113.7" } });
    assert.equal(l.status, 200, "login works with a pre-parsed body");
    assert.equal((await c.post("/api/v1/admin/auth/login", { email: 1 })).status, 400);
    s.closeAllConnections(); await new Promise((r) => s.close(r));
    const { getApp } = require("../server/bootstrap"); await getApp().close();
  } finally { for (const k of ["DATABASE_URL", "SECRETS_ENCRYPTION_KEY", "CRON_SECRET", "MV_COOKIE_SECURE", "VERCEL"]) delete process.env[k]; resetApp(); }
});

test("config: missing/short keys are reported by NAME only; defaults; proxy trust follows the platform", () => {
  const bad = load({});
  assert.equal(bad.ok, false); assert.deepEqual(bad.problems.sort(), ["DATABASE_URL", "SECRETS_ENCRYPTION_KEY"]);
  assert.equal(load({ DATABASE_URL: "postgres://u:p@h/d", SECRETS_ENCRYPTION_KEY: "short" }).ok, false);
  assert.ok(!JSON.stringify(load({ DATABASE_URL: "postgres://u:SECRETPW@h/d", SECRETS_ENCRYPTION_KEY: "short" }).problems).includes("SECRETPW"));
  const ok = load({ ...TEST_ENV, DATABASE_URL: "postgres://u:p@h/d" });
  assert.equal(ok.ok, true); assert.equal(ok.trustProxy, false); assert.equal(ok.basePath, "/api/v1");
  assert.equal(load({ ...TEST_ENV, DATABASE_URL: "postgres://u:p@h/d", VERCEL: "1" }).trustProxy, true);
  assert.equal(load({ ...TEST_ENV, DATABASE_URL: "postgres://u:p@h/d", VERCEL: "1", MV_TRUST_PROXY: "0" }).trustProxy, false);
  assert.equal(load({ ...TEST_ENV, DATABASE_URL: "postgres://u:p@h/d", SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("hex") }).ok, true, "hex keys accepted");
  assert.throws(() => { load({ ...TEST_ENV, DATABASE_URL: "postgres://u:p@h/d" }).keys.ipHash = 1; }, TypeError, "config is frozen");
  assert.equal(load({ ...TEST_ENV, DATABASE_URL: "postgres://u:p@h/d", MV_COOKIE_SECURE: "false" }).adminCookieName, "mv_admin_sid", "no __Host- prefix without Secure");
});

test("vercel.json is valid, additive, and blocks server files on Vercel (static check; real behaviour needs a preview deploy)", () => {
  const cfg = JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "..", "vercel.json"), "utf8"));
  assert.deepEqual(cfg.rewrites, [{ source: "/api/v1/:path*", destination: "/api/v1" }]);
  const blocked = cfg.redirects.map((r) => r.source);
  for (const s of ["/server/:path*", "/package.json", "/package-lock.json"]) assert.ok(blocked.includes(s), s);
  assert.equal(cfg.crons, undefined, "no cron added without approval");
  assert.ok(cfg.headers.length >= 2 && cfg.functions["api/*.js"].maxDuration === 10, "existing header and function rules untouched");
});
