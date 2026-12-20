"use strict";
/* Browser tests for the player-facing Premium page (/premium/): real Chromium -> real Node host -> real PostgreSQL.
   Covers registration + email verification link, the verified-email gate, a full seat -> ads -> active -> launch cycle with the
   built-in TEST ad provider, a second player queueing and being promoted, token verification by the "provider", password reset,
   sign-out, and that a signed-out page shows no premium data. Google sign-in and real ad networks are NOT exercised (see KNOWN-ISSUES). */
const test = require("node:test"); const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { startPostgres } = require("./lib/pg-harness"); const { TEST_ENV, ADMIN, client } = require("./lib/app-harness");
const { createDb } = require("../server/db/pool"); const migrate = require("../server/db/migrate"); const { install } = require("../server/install");
const pw = require("../server/auth/password"); const { resetApp } = require("../server/bootstrap");

let pg, host, base, browser, db, admin;
const PASS = "player pass phrase 99!";
test.before(async () => {
  pg = await startPostgres(); const url = await pg.createDatabase("player");
  db = createDb({ connectionString: url, max: 3, log: { error() {}, log() {}, warn() {} } }); await migrate.up(db); await install(db, { email: ADMIN.email, passwordHash: await pw.hashPassword(ADMIN.password) });
  resetApp(); const { createServer } = require("../server/adapters/node");
  host = createServer({ env: { ...TEST_ENV, MV_COOKIE_SECURE: "false", DATABASE_URL: url }, log: { error() {}, log() {}, warn() {} } });
  await new Promise((r) => host.server.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${host.server.address().port}`;
  browser = await chromium.launch();
  // seed through the admin API, exactly as an operator would
  admin = client(base); const l = await admin.post("/api/v1/admin/auth/login", ADMIN); const hd = { headers: { "x-csrf-token": l.json.csrfToken } };
  const P = (path, body, m = "post") => admin[m]("/api/v1" + path, body, hd);
  const prov = (await P("/admin/providers", { slug: "acme", name: "Acme", kind: "landing", landingUrl: "https://example.com/acme" })).json.provider;
  assert.equal((await P("/admin/providers/" + prov.id, { status: "active" }, "put")).status, 200);
  const auth = (await P("/admin/authorizations", { providerId: prov.id, basis: "owned_content", reference: "test-contract", maxConcurrent: 1 })).json.id; await P(`/admin/authorizations/${auth}/status`, { status: "approved" });
  assert.equal((await P("/admin/slots", { label: "Seat 1", providerId: prov.id, authorizationId: auth, enabled: true })).status, 200);
  assert.equal((await P("/admin/offerings", { providerId: prov.id, title: "Acme Premium" })).status, 200);
  assert.equal((await P("/admin/ads/providers", { slug: "qa", name: "QA test ads", kind: "test", enabled: true })).status, 200);
  const s = await admin.put("/api/v1/admin/settings", { values: { "flags.premium_enabled": true, "ads.test_provider_enabled": true, "premium.ads_required": 1, "premium.capacity": 1 } }, hd); assert.equal(s.status, 200, s.text);
});
test.after(async () => { if (browser) await browser.close(); if (host) { host.server.closeAllConnections(); await new Promise((r) => host.server.close(r)); await host.app.close(); } if (db) await db.close(); if (pg) await pg.stop(); resetApp(); });

async function newPlayer() {
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } }); const page = await ctx.newPage(); const errors = [];
  page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error" && !/status of (4\d\d)/.test(m.text())) errors.push(m.text()); });
  await ctx.route("https://example.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>provider page</p>" }));
  return { ctx, page, errors };
}
async function signUp(p, email) {
  await p.page.goto(base + "/premium/"); await p.page.waitForSelector("#f-email"); await p.page.click('[data-mode="register"]');
  await p.page.fill("#f-email", email); await p.page.fill("#f-pass", PASS); await p.page.click("#f-submit");
  await p.page.waitForSelector("#auth-notice.ok"); assert.match(await p.page.textContent("#auth-notice"), /confirmation email|confirm/i);   // same message whether or not the address already existed
  await p.page.fill("#f-email", email); await p.page.fill("#f-pass", PASS); await p.page.click("#f-submit"); await p.page.waitForSelector("#who");
}
const mailLink = async (email, re) => { const r = await db.one("SELECT body FROM email_outbox WHERE to_email = $1 AND body ~ $2 ORDER BY id DESC LIMIT 1", [email, re]); return /(\/premium\/#[a-z]+=[A-Za-z0-9_-]+)/.exec(r.body)[1]; };

let A, B;
test("signed-out visitors see only the sign-in form, never premium data", async () => {
  A = await newPlayer(); await A.page.goto(base + "/premium/"); await A.page.waitForSelector("#f-email");
  assert.equal(await A.page.locator("#join, #state-none").count(), 0); assert.doesNotMatch(await A.page.textContent("body"), /Seat 1|Acme/);
  assert.equal((await fetch(base + "/api/v1/premium/status")).status, 401);
  assert.match(JSON.stringify(await (await fetch(base + "/api/v1/premium/offerings")).json()), /Acme Premium/, "offerings are the one public premium list");
});

test("register -> unverified accounts are blocked -> verification link -> verified", async () => {
  await signUp(A, "alice@example.com"); await A.page.waitForSelector("#resend");
  await A.page.click("#join"); await A.page.waitForSelector("#notice"); assert.match(await A.page.textContent("#notice"), /Confirm your email/i);
  const link = await mailLink("alice@example.com", "verify="); await A.page.goto(base + link.replace(/#.*/, "") + "x"); await A.page.goto(base + link); await A.page.reload();
  await A.page.waitForSelector("#who"); await A.page.waitForFunction(() => !document.getElementById("resend"));
  const reuse = await client(base).post("/api/v1/auth/verify-email", { token: link.split("=")[1] }); assert.ok(reuse.status >= 400, "a verification link works once");
});

test("a seat, one ad, active session countdown, launch hands the provider a token the provider can verify", async () => {
  await A.page.goto(base + "/premium/"); await A.page.waitForSelector("#join"); await A.page.click("#join");
  await A.page.waitForSelector("#watch-ad"); assert.match(await A.page.textContent("main"), /1 more ad/);
  await A.page.click("#watch-ad"); await A.page.waitForSelector("#launch", { timeout: 30000 }).catch(async (e) => { throw new Error("no launch; page=" + (await A.page.textContent("main")).slice(0, 300) + " errors=" + JSON.stringify(A.errors)); }); assert.match(await A.page.textContent("#left"), /^\d+:\d\d$/);
  const popup = A.ctx.waitForEvent("page"); await A.page.click("#launch"); const pp = await popup; await pp.waitForLoadState().catch(() => {});
  const u = new URL(pp.url()); assert.equal(u.origin + u.pathname, "https://example.com/acme"); const token = u.searchParams.get("mv_token"); assert.ok(token && token.length >= 20);
  assert.deepEqual((await (await fetch(base + "/api/v1/premium/verify-token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })).json()).valid, true);
  assert.equal((await (await fetch(base + "/api/v1/premium/verify-token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "x".repeat(30) }) })).json()).valid, false);
});

test("a second player waits in line and is offered the seat when the first ends their session", async () => {
  B = await newPlayer(); await signUp(B, "bob@example.com"); const link = await mailLink("bob@example.com", "verify="); await B.page.goto(base + link); await B.page.reload(); await B.page.waitForFunction(() => !document.getElementById("resend") && document.getElementById("join"));
  await B.page.click("#join"); await B.page.waitForSelector("#pos"); assert.equal(await B.page.textContent("#pos"), "#1");
  await A.page.click("#leave, button:has-text('End session')"); await A.page.waitForSelector("#join", { timeout: 15000 });
  await B.page.waitForSelector("#accept", { timeout: 20000 }); await B.page.click("#accept"); await B.page.waitForSelector("#watch-ad");
  assert.equal((await db.one("SELECT count(*)::int AS n FROM reservations WHERE state IN ('reserved','active')")).n, 1, "exactly one seat is held");
});

test("password reset by emailed link; the old password stops working; sign out clears the page", async () => {
  const C = await newPlayer(); await signUp(C, "carol@example.com"); await C.page.click("#signout"); await C.page.waitForSelector("#f-email");
  await C.page.click('button:has-text("Forgot password?")'); await C.page.fill("#f-email", "carol@example.com"); await C.page.click("#f-submit"); await C.page.waitForSelector("#auth-notice");
  const ghost = await client(base).post("/api/v1/auth/forgot-password", { email: "nobody@example.com" }); const real = await client(base).post("/api/v1/auth/forgot-password", { email: "carol@example.com" }); assert.equal(ghost.status, real.status, "no account enumeration");
  const link = await mailLink("carol@example.com", "reset="); await C.page.goto(base + "/premium/"); await C.page.goto(base + link); await C.page.reload(); await C.page.waitForSelector("#r-pass");
  await C.page.fill("#r-pass", "brand new pass phrase 77!"); await C.page.click("#r-submit"); await C.page.waitForSelector("#f-email");
  assert.ok((await client(base).post("/api/v1/auth/login", { email: "carol@example.com", password: PASS })).status >= 400);
  await C.page.fill("#f-email", "carol@example.com"); await C.page.fill("#f-pass", "brand new pass phrase 77!"); await C.page.click("#f-submit"); await C.page.waitForSelector("#who");
  await C.page.click("#signout"); await C.page.waitForSelector("#f-email"); assert.equal(await C.page.locator("#who").count(), 0);
  assert.deepEqual(C.errors, []); await C.ctx.close();
});

test("no script errors on the player page; mobile layout has no horizontal scroll", async () => {
  assert.deepEqual(A.errors, []); assert.deepEqual(B.errors, []);
  assert.equal(await B.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
});
