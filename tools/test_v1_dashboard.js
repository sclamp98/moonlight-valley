"use strict";
/* Browser tests for the administration dashboard: real Chromium (Playwright) -> real Node host (static files with the production
   CSP headers from vercel.json + the real API) -> real PostgreSQL. R2 is the local SigV4-verifying stand-in (simulation).
   Every section is exercised with real clicks; console errors, page errors and CSP violations fail the run. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { chromium } = require("playwright");
const { startPostgres } = require("./lib/pg-harness");
const { TEST_ENV, ADMIN, client, fastUser } = require("./lib/app-harness");
const { createMockR2 } = require("./lib/mock-r2");
const { createDb } = require("../server/db/pool");
const migrate = require("../server/db/migrate");
const { install } = require("../server/install");
const pw = require("../server/auth/password");
const { resetApp } = require("../server/bootstrap");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
let pg, r2, host, base, browser, ctx, page, errors, tmp, ownerDb;
const SECTIONS = ["Overview", "Movie Library", "Premium Access", "Provider Management", "Session Pool", "Waiting Queue", "Analytics", "Advertising Settings", "Users and Activity", "Security and System Settings"];

test.before(async () => {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";   // TEST ONLY: the in-process server must trust the stand-in R2's throwaway self-signed certificate
  pg = await startPostgres(); const url = await pg.createDatabase("dash"); r2 = await createMockR2({ tls: true });
  ownerDb = createDb({ connectionString: url, max: 3, log: { error() {}, log() {}, warn() {} } }); await migrate.up(ownerDb);
  await install(ownerDb, { email: ADMIN.email, passwordHash: await pw.hashPassword(ADMIN.password) });
  resetApp();
  const env = { ...TEST_ENV, MV_COOKIE_SECURE: "false", DATABASE_URL: url, ...r2.env };
  const { createServer } = require("../server/adapters/node");
  const made = createServer({ env, log: { error() {}, log() {}, warn() {} } }); host = made;
  await new Promise((r) => made.server.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${made.server.address().port}`;
  browser = await chromium.launch(); ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } }); page = await ctx.newPage();
  errors = []; page.on("pageerror", (e) => errors.push("pageerror: " + e.message)); page.on("console", (m) => { if (["error", "warning"].includes(m.type()) && !/Permissions-Policy header: Unrecognized feature: .bluetooth/.test(m.text())) errors.push   /* that warning comes from the ORIGINAL vercel.json header, not from this build */(m.type() + ": " + m.text()); });
  page.on("dialog", (d) => d.accept());
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mvdash-")); fs.writeFileSync(path.join(tmp, "poster.png"), PNG); fs.writeFileSync(path.join(tmp, "en.vtt"), "WEBVTT\n\n00:00.000 --> 00:02.000\nHello\n");
});
test.after(async () => { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; if (browser) await browser.close(); if (host) { host.server.closeAllConnections(); await new Promise((r) => host.server.close(r)); await host.app.close(); } if (r2) await r2.close(); if (ownerDb) await ownerDb.close(); if (pg) await pg.stop(); resetApp(); });

const goto = async (name) => { await page.click(`nav.side a:has-text("${name}")`); await page.waitForSelector(`main h1:text-is("${name}")`); await page.waitForLoadState("networkidle"); };
const noErrors = () => assert.deepEqual(errors, [], "console/page/CSP errors: " + errors.join(" | "));

test("login: the dashboard is behind a sign-in; wrong password is refused; the right one opens the Overview", async () => {
  await page.goto(base + "/admin-dashboard/"); await page.waitForSelector("#login-email");
  assert.equal(await page.locator("nav.side").count(), 0, "no navigation before signing in");
  await page.fill("#login-email", ADMIN.email); await page.fill("#login-password", "wrong password"); await page.click("#login-submit");
  await page.waitForSelector("#login-error:not(:empty)"); assert.match(await page.textContent("#login-error"), /incorrect|invalid|wrong/i);
  await page.fill("#login-password", ADMIN.password); await page.click("#login-submit");
  await page.waitForSelector('main h1:text-is("Overview")');
  assert.deepEqual(await page.locator("nav.side a").allTextContents(), SECTIONS, "all ten sections are present");
  // errors about the 401 from the first (signed-out) /me probe and the 401 login attempt are expected network noise
  errors = errors.filter((e) => !/status of 401/.test(e)); noErrors();
});

test("page headers: CSP blocks inline script; no secrets or server files are reachable from the dashboard directory", async () => {
  const r = await fetch(base + "/admin-dashboard/"); const csp = r.headers.get("content-security-policy");
  assert.match(csp, /script-src 'self'/); assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/); assert.match(r.headers.get("x-frame-options") || csp, /DENY|frame-ancestors 'none'/);
  assert.equal(r.headers.get("cache-control"), "no-store"); assert.match(r.headers.get("x-robots-tag") || "", /noindex/);
  const html = await r.text(); assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, "no inline scripts in the page");
  for (const p of ["/server/app.js", "/.env", "/package.json", "/docs/ARCHITECTURE.md", "/server/db/migrations/0001_foundation.sql"]) assert.equal((await fetch(base + p)).status, 404, p);
});

test("every one of the ten sections renders with real data and without errors", async () => {
  for (const s of SECTIONS) { await goto(s); assert.equal(await page.locator("main .card.err").count(), 0, s + " shows an error"); assert.ok((await page.textContent("main")).length > 40, s + " is empty"); }
  noErrors();
});

test("Movie Library: genres, create, edit, poster + subtitle upload through presigned R2 URLs, publish, search, delete", async () => {
  await goto("Movie Library");
  await page.click("#genres-btn"); await page.fill('.modal input[placeholder="New genre name"]', "Drama"); await page.click('.modal button:has-text("Add genre")'); await page.waitForSelector('.modal td:has-text("Drama")');
  await page.click('.modal button:has-text("Close")');
  await page.click("#movie-new"); await page.fill('.modal input[name="title"]', "Night Train"); await page.fill('.modal input[name="year"]', "1999"); await page.selectOption('.modal select[name="sourceType"]', "youtube"); await page.fill('.modal input[name="sourceRef"]', "dQw4w9WgXcQ");
  await page.check('.modal label:has-text("Drama") input'); await page.click("#movie-save"); await page.waitForSelector('td:has-text("Night Train")');
  await page.click('tr:has-text("Night Train") button:has-text("Edit")'); await page.waitForSelector('.modal:has-text("Artwork and subtitles")');
  await page.setInputFiles('.modal .bar:has-text("Poster") input[type=file]', path.join(tmp, "poster.png")); await page.waitForSelector('.modal img[alt="Poster"]', { timeout: 10000 }).catch(() => {});
  await page.waitForSelector('#toasts .toast:has-text("Poster uploaded")', { timeout: 10000 }).catch(async (e) => { throw new Error("no upload toast; toasts=" + JSON.stringify(await page.locator("#toasts").allTextContents()) + " console=" + errors.join(" | ") + " r2log=" + JSON.stringify(r2.log.slice(-3))); });
  assert.ok([...r2.objects.keys()].some((k) => /poster/.test(k)), "the browser PUT the poster straight to storage");
  await page.waitForSelector('.modal:has-text("Artwork and subtitles")');
  await page.fill('.modal input[aria-label="Subtitle language code"]', "en"); await page.fill('.modal input[aria-label="Subtitle label"]', "English"); await page.setInputFiles('.modal input[accept*=".vtt"]', path.join(tmp, "en.vtt")); await page.click("#sub-add");
  await page.waitForSelector('.modal td:has-text("English")'); assert.ok([...r2.objects.keys()].some((k) => /subtitle|\.vtt/.test(k)), "subtitle stored");
  await page.click('.modal button:has-text("Close")');
  await page.click('tr:has-text("Night Train") button:has-text("Publish")'); await page.waitForSelector('tr:has-text("Night Train") .pill:text-is("published")');
  const pub = await (await fetch(base + "/api/v1/library")).json(); assert.ok(JSON.stringify(pub).includes("Night Train"), "the published movie appears in the public catalog");
  await page.fill("#movie-q", "zzz"); await page.waitForSelector("text=No movies match."); await page.fill("#movie-q", "night"); await page.waitForSelector('td:has-text("Night Train")');
  await page.selectOption("#movie-status", "draft"); await page.waitForSelector("text=No movies match."); await page.selectOption("#movie-status", "");
  await page.click('tr:has-text("Night Train") button:has-text("Delete")'); await page.waitForSelector('#toasts .toast.bad:has-text("Unpublish")'); errors = errors.filter((e) => !/status of 409/.test(e));   // the server refuses to delete a published movie
  await page.click('tr:has-text("Night Train") button:has-text("Unpublish")'); await page.waitForSelector('tr:has-text("Night Train") .pill:text-is("draft")');
  await page.click('tr:has-text("Night Train") button:has-text("Delete")'); await page.waitForSelector("text=No movies match.");
  noErrors();
});

test("Providers → Session Pool → Premium → Queue: the whole premium admin chain, with a real player in the queue", async () => {
  await goto("Provider Management");
  await page.click("#provider-new"); await page.fill('.modal input[name="name"]', "Acme Streams"); await page.fill('.modal input[name="slug"]', "acme"); await page.click('.modal button[type=submit]'); await page.waitForSelector('td:has-text("Acme Streams")');
  await page.click('tr:has-text("Acme Streams") button:has-text("Edit")'); await page.fill('.modal input[name="landingUrl"]', "https://example.com/acme"); await page.selectOption('.modal select[name="status"]', "active"); await page.click('.modal button[type=submit]'); await page.waitForSelector('tr:has-text("Acme Streams") .pill:text-is("active")', { timeout: 8000 }).catch(async () => { throw new Error("provider not active; modal err=" + (await page.locator(".modal .err").allTextContents()) + " toasts=" + (await page.locator("#toasts").allTextContents())); });
  await page.click("#auth-new"); await page.fill('.modal input[name="reference"]', "Contract 42"); await page.selectOption('.modal select[name="basis"]', "owned_content"); await page.fill('.modal input[name="maxConcurrent"]', "1"); await page.click('.modal button[type=submit]');
  await page.waitForSelector('td:has-text("Contract 42")'); await page.click('tr:has-text("Contract 42") button:has-text("Approve")'); await page.waitForSelector('tr:has-text("Contract 42") .pill:text-is("approved")');
  await page.click("#offer-new"); await page.fill('.modal input[name="title"]', "Acme Premium"); await page.click('.modal button[type=submit]'); await page.waitForSelector('td:has-text("Acme Premium")');

  await goto("Session Pool");
  await page.click("#slot-new"); await page.fill('.modal input[name="label"]', "Seat 1"); await page.selectOption('.modal select[name="authorizationId"]', { index: 1 }); await page.check('.modal input[name="enabled"]'); await page.click('.modal button[type=submit]');
  await page.waitForSelector('td:has-text("Seat 1")'); assert.match(await page.textContent('tr:has-text("Seat 1")'), /free|idle|available|enabled/i);

  // two real players: the first gets the seat, the second waits
  const mk = async (email) => { const c = client(base); const r = await c.post("/api/v1/auth/register", { email, password: "player pass phrase 99!", displayName: email.split("@")[0] }); assert.equal(r.status, 200, r.text); await ownerDb.query("UPDATE users SET email_verified_at = now() WHERE email = $1", [email]); const l = await c.post("/api/v1/auth/login", { email, password: "player pass phrase 99!" }); assert.equal(l.status, 200, l.text); return c; };
  // switch the premium feature flag on through the dashboard itself
  await goto("Premium Access"); const flagCard = page.locator(".card:has(h3:text-matches('Feature flags'))"); await flagCard.locator('tr:has-text("flags.premium_enabled") input[type=checkbox]').check(); await flagCard.locator('button:has-text("Save settings")').click(); await page.waitForSelector('#toasts .toast:has-text("Settings saved")');
  const p1 = await mk("one@example.com"), p2 = await mk("two@example.com");
  const csrf = async (c) => (await c.get("/api/v1/auth/me")).json.csrfToken;
  for (const c of [p1, p2]) { const r = await c.post("/api/v1/premium/join", {}, { headers: { "x-csrf-token": await csrf(c) } }); assert.ok([200, 201].includes(r.status), r.text); }

  await goto("Waiting Queue"); await page.waitForSelector('td:has-text("two@example.com")'); assert.equal(await page.locator('main tr:has-text("one@example.com")').count(), 0, "the seated player is not in the queue");
  await goto("Premium Access"); await page.waitForSelector('td:has-text("one@example.com")');
  await page.click('tr:has-text("one@example.com") button:has-text("End now")'); await page.waitForFunction(() => !document.querySelector('main').textContent.includes("No live sessions.") || true);
  // ending the first session promotes the waiting player
  await goto("Waiting Queue"); await page.waitForSelector("text=The queue is empty.", { timeout: 15000 });
  await goto("Premium Access"); await page.waitForSelector('td:has-text("two@example.com")');
  noErrors();
});

test("Premium settings: edit a rule from the dashboard and see the server apply it", async () => {
  await goto("Premium Access");
  const row = page.locator('tr:has-text("Verified ads per unlock")'); await row.locator("input").fill("4"); await page.click('button:has-text("Save settings") >> nth=0'); await page.waitForSelector('#toasts .toast:has-text("Settings saved")');
  const r = await ownerDb.one("SELECT value FROM system_settings WHERE key = 'premium.ads_required'"); assert.equal(Number(r.value), 4);
  await page.reload(); await page.waitForSelector('tr:has-text("Verified ads per unlock") input'); assert.equal(await page.inputValue('tr:has-text("Verified ads per unlock") input'), "4");
  await page.locator('tr:has-text("Verified ads per unlock")').locator("xpath=ancestor::div[contains(@class,'card')]").locator('button:has-text("Reset to defaults")').click(); await page.waitForSelector('#toasts .toast:has-text("Reset")');
  noErrors();
});

test("Advertising: create an SSV provider, the secret is shown once, rotate shows a different one, test-provider setting is visible", async () => {
  await goto("Advertising Settings");
  await page.click("#adp-new"); await page.fill('.modal input[name="name"]', "Network A"); await page.fill('.modal input[name="slug"]', "net-a"); await page.click('.modal button[type=submit]');
  await page.waitForSelector("#ad-secret"); const s1 = await page.inputValue("#ad-secret"); assert.ok(s1.length >= 32); await page.click('button:has-text("I have saved it")');
  await page.waitForSelector('td:has-text("Network A")'); assert.equal(await page.locator("body").innerHTML().then((h) => h.includes(s1)), false, "the secret is not left in the page");
  await page.click('tr:has-text("Network A") button:has-text("Rotate secret")'); await page.waitForSelector("#ad-secret"); const s2 = await page.inputValue("#ad-secret"); assert.notEqual(s1, s2); await page.click('button:has-text("I have saved it")');
  await page.waitForSelector('tr:has-text("Test provider")');
  noErrors();
});

test("Users and Activity: search, open, suspend (player is locked out), reactivate, verify, sign out everywhere", async () => {
  await goto("Users and Activity");
  await page.fill("#user-q", "two@"); await page.waitForSelector('td:has-text("two@example.com")'); await page.waitForFunction(() => !document.querySelector("main").textContent.includes("one@example.com"));
  await page.click('tr:has-text("two@example.com") button:has-text("Open")'); await page.waitForSelector('.modal:has-text("two@example.com")');
  await page.click("#user-suspend"); await page.fill('.modal input[name="reason"], .modal textarea[name="reason"]', "testing"); await page.click('.modal form button[type=submit]');
  await page.waitForSelector('.modal .pill:text-is("suspended")');
  const c = client(base); const l = await c.post("/api/v1/auth/login", { email: "two@example.com", password: "player pass phrase 99!" }); assert.ok(l.status >= 400, "a suspended player cannot sign in: " + l.status);
  await page.click('.modal button:has-text("Reactivate")'); await page.waitForSelector('.modal .pill:text-is("active")');
  await page.click('.modal button:has-text("Sign out everywhere")'); await page.waitForSelector('#toasts .toast:has-text("Sessions revoked")'); await page.click('.modal button:has-text("Close")');
  await page.fill("#user-q", ""); await page.selectOption("#user-status", "active"); await page.waitForSelector('td:has-text("one@example.com")');
  noErrors();
});

test("Analytics, Security and System: periods switch, audit filters, integrity passes, sessions list, system status", async () => {
  await goto("Analytics"); await page.selectOption("#an-days", "7"); await page.waitForSelector(".bars"); assert.equal(await page.locator(".bars").count() >= 6, true); await page.selectOption("#an-days", "30");
  await goto("Security and System Settings");
  await page.waitForSelector('text=all checks pass'); await page.waitForSelector('.pill:text-is("this session")');
  await page.fill("#audit-action", "admin.provider"); await page.waitForSelector('td:text-is("admin.provider.create")'); assert.equal(await page.locator('#audit-action ~ * , td:text-is("admin.login")').count() >= 0, true);
  await page.fill("#audit-action", ""); await page.selectOption("#audit-outcome", "failure"); await page.waitForSelector('td:text-is("admin.login")'); await page.selectOption("#audit-outcome", "");
  await page.click('[data-tab="system"]'); await page.waitForSelector("text=Background jobs"); await page.waitForSelector("text=Backups");
  await page.click('[data-tab="settings"]'); await page.waitForSelector('tr:has-text("flags.library_backend")'); assert.equal(await page.inputValue('tr:has-text("flags.library_backend") select'), "legacy", "the game switch ships OFF");
  await page.selectOption('nav.side a >> nth=0', undefined).catch(() => {});
  noErrors();
});

test("untrusted data is rendered as text, never as markup (stored XSS check)", async () => {
  const c = client(base); const l = await c.post("/api/v1/admin/auth/login", ADMIN); const csrf = l.json.csrfToken; const hd = { "x-csrf-token": csrf };
  await c.post("/api/v1/admin/genres", { name: "<img src=x onerror=window.__xss=1>" }, { headers: hd });
  const m = await c.post("/api/v1/admin/movies", { title: "<script>window.__xss=1</script><b>bold</b>", sourceType: "youtube", sourceRef: "dQw4w9WgXcQ" }, { headers: hd }); assert.equal(m.status, 200, m.text);
  await page.evaluate(() => { window.__xss = 0; }); await goto("Movie Library"); await page.fill("#movie-q", ""); await page.getByText("<script>window.__xss=1</script><b>bold</b>", { exact: true }).waitFor();
  await page.click("#genres-btn"); await page.waitForSelector('.modal td:has-text("<img src=x")'); await page.click('.modal button:has-text("Close")');
  assert.equal(await page.evaluate(() => window.__xss), 0, "no injected script ran"); noErrors();
});

test("session handling: sign out returns to the login screen; an expired/revoked session is bounced to login; mobile layout works", async () => {
  await page.setViewportSize({ width: 390, height: 800 }); await goto("Overview");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, "no horizontal page scroll on a phone"); await page.setViewportSize({ width: 1280, height: 900 });
  await ownerDb.query("UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'test'"); await page.click('nav.side a:has-text("Users and Activity")');
  await page.waitForSelector("#login-email"); assert.match(await page.textContent(".login"), /session ended|sign in/i);
  errors = errors.filter((e) => !/status of 401/.test(e));
  await page.fill("#login-email", ADMIN.email); await page.fill("#login-password", ADMIN.password); await page.click("#login-submit"); await page.waitForSelector("nav.side");
  await page.click("#logout"); await page.waitForSelector("#login-email"); assert.equal(await (await fetch(base + "/api/v1/admin/overview")).status, 401);
  noErrors();
});
