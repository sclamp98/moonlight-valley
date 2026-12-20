"use strict";
/* Operations: backup, tamper detection, encrypted backup, restore into a fresh database and RUN THE APP on it, restore safety rules,
   least-privilege role audit, analytics rollups. Real PostgreSQL + real pg_dump/pg_restore (local server, not Neon). */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { startPostgres } = require("./lib/pg-harness");
const { bootApp, adminClient, client, fastUser, ADMIN, asRole, APP_ROLE } = require("./lib/app-harness");
const ops = require("../server/ops/backup");
const grants = require("../server/db/grants");
const { createDb } = require("../server/db/pool");

let pg; test.before(async () => { pg = await startPostgres(); }); test.after(async () => { if (pg) await pg.stop(); });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mv-bk-"));
const isWin = process.platform === "win32";

/* Cleanup scope. Everything a test opens (app instances, pg clients/pools, temp dirs, role changes) is registered the moment it exists and
   released in REVERSE order inside a finally, so it is released even when an assertion, a backup or a restore throws. A failing cleanup
   step never stops the remaining steps and never hides the test's own failure (it is printed instead); if the test itself passed, a
   failed cleanup fails the test, so a leak cannot go unnoticed. */
async function scoped(body) {
  const stack = [], c = {
    add: (fn) => { stack.push(fn); },
    tmp: () => { const d = tmp(); stack.push(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; },
    app: (t) => { stack.push(() => t.close()); return t; },
  };
  let failed = false;
  try { return await body(c); } catch (e) { failed = true; throw e; }
  finally {
    const errs = [];
    while (stack.length) { try { await stack.pop()(); } catch (e) { errs.push(e); } }
    if (errs.length) { for (const e of errs) console.error("[test_v1_ops] cleanup failed:", (e && e.stack) || e); if (!failed) throw new AggregateError(errs, "test cleanup failed"); }
  }
}

/* Owner-only check. POSIX mode bits are meaningful on POSIX only. On Windows, fs mode bits do NOT express NTFS ACLs (chmod/0o600 there only
   toggles the read-only flag), so asserting them would prove nothing. There it is reported as NOT APPLICABLE and Windows ACL protection
   of backup files is explicitly NOT verified by this test. */
function assertOwnerOnly(tc, files, what) {
  if (isWin) { tc.diagnostic(`NOT APPLICABLE on Windows: POSIX owner-only mode check for ${what} skipped; NTFS ACLs were NOT verified`); return; }
  for (const f of files) assert.equal(fs.statSync(f).mode & 0o077, 0, `${path.basename(f)} is owner-only`);
}

async function populated(c) {
  const url = await pg.createDatabase("ops"); const t = c.app(await bootApp(url)); const a = await adminClient(t.base); // t is registered for cleanup before anything else can throw
  await fastUser(t, "x@example.com"); await a.post("/api/v1/admin/genres", { name: "Drama" });
  await a.post("/api/v1/admin/movies", { title: "Backup Me", sourceType: "youtube", sourceRef: "dQw4w9WgXcQ" });
  await a.put("/api/v1/admin/settings", { values: { "premium.capacity": 4 } });
  return { url, t, a };
}

test("backup -> manifest, checksum, permissions; restore into a new database reproduces everything and the app RUNS on it", (tc) => scoped(async (c) => {
  const { url } = await populated(c); const dir = c.tmp();
  const { file, manifest } = await ops.backup({ url, dir });
  assert.ok(fs.existsSync(file) && fs.existsSync(file + ".manifest.json")); assert.equal(manifest.schemaVersion, "0006"); assert.equal(manifest.administrators, 1); assert.equal(manifest.tableRows.movies, 1); assert.equal(manifest.tableRows.users, 1);
  assertOwnerOnly(tc, [file, file + ".manifest.json"], "backup and manifest files");
  assert.ok(!JSON.stringify(manifest).includes(ADMIN.password), "no secrets in the manifest");
  const target = await pg.createDatabase("restored");
  const r = await ops.restore({ file, targetUrl: target, liveUrl: url }); assert.equal(r.ok, true, r.problems.join(";"));
  // the restored database is a working system: log in as the admin and read the data back
  const t2 = c.app(await bootApp(target, { installAdmin: false, migrateDb: false }));
  const a2 = await adminClient(t2.base);
  assert.equal((await a2.get("/api/v1/admin/movies")).json.movies[0].title, "Backup Me");
  assert.equal((await a2.get("/api/v1/admin/settings")).json.settings.find((s) => s.key === "premium.capacity").value, 4, "settings survived");
  assert.equal((await a2.get("/api/v1/admin/security/integrity")).json.ok, true, "the one-admin guarantees survived the restore");
  await assert.rejects(t2.db.query("INSERT INTO admin_users (email, password_hash) VALUES ('b@example.com', '$argon2id$x')"), /unique|duplicate/i, "constraints and triggers were restored too");
}));

test("restore safety: corrupt file, live database, non-empty target, wrong/missing key, missing manifest", () => scoped(async (c) => {
  const { url, t } = await populated(c); const dir = c.tmp(); const { file } = await ops.backup({ url, dir });
  const target = await pg.createDatabase("rs");
  await assert.rejects(ops.restore({ file, targetUrl: url, liveUrl: url }), /live database/);
  const bad = path.join(dir, "copy.dump"); fs.copyFileSync(file, bad); fs.copyFileSync(file + ".manifest.json", bad + ".manifest.json");
  const buf = fs.readFileSync(bad); buf[200] ^= 0xff; fs.writeFileSync(bad, buf);
  await assert.rejects(ops.restore({ file: bad, targetUrl: target }), /checksum mismatch/);
  await assert.rejects(ops.restore({ file, targetUrl: url }), /not empty/, "a database that already has tables is never restored into");
  await assert.rejects(ops.restore({ file: path.join(dir, "nope.dump"), targetUrl: target }), /missing/);
  // encrypted backup: round trip, wrong key, truncation, modification
  const key = ops.backupKey(Buffer.alloc(32, 9)), wrong = ops.backupKey(Buffer.alloc(32, 8));
  const enc = await ops.backup({ url, dir, encryptKey: key, now: new Date(Date.now() + 5000) });
  assert.match(enc.file, /\.enc$/); assert.equal(enc.manifest.encrypted, true);
  assert.ok(!fs.readFileSync(enc.file).includes(Buffer.from("Backup Me")), "movie titles are not visible in the encrypted file");
  await assert.rejects(ops.restore({ file: enc.file, targetUrl: target }), /encrypted/);
  await assert.rejects(ops.restore({ file: enc.file, targetUrl: target, decryptKey: wrong }), /wrong key|modified/);
  const ok = await ops.restore({ file: enc.file, targetUrl: target, decryptKey: key }); assert.equal(ok.ok, true, ok.problems.join(";"));
  const drill = await ops.verifyRestore({ file: enc.file, adminUrl: url.replace(/\/[^/]+$/, "/postgres"), decryptKey: key }); assert.equal(drill.ok, true, "the DR drill passes and cleans up after itself");
  const left = new (require("pg").Client)({ connectionString: url.replace(/\/[^/]+$/, "/postgres") }); c.add(() => left.end()); await left.connect();
  assert.equal((await left.query("SELECT count(*)::int AS n FROM pg_database WHERE datname LIKE 'mv_restore_check_%'")).rows[0].n, 0);
  await ops.logRun(t.db, "backup", { ok: true, file: enc.file, manifest: enc.manifest });
  const a = await adminClient(t.base); const sys = await a.get("/api/v1/admin/system/status"); assert.equal(sys.json.backups[0].ok, true); assert.equal(sys.json.backupStale, false);
}));

test("least privilege: the application role cannot do what the owner can; the role audit is clean; verify catches a dangerous role", () => scoped(async (c) => {
  const { url, t } = await populated(c);
  assert.deepEqual(await grants.auditRole(t.db, APP_ROLE), [], "app role has no TRUNCATE/DDL/ownership, no superuser");
  const app = createDb({ connectionString: asRole(url, APP_ROLE), max: 2 }); let appOpen = true; const closeApp = async () => { if (appOpen) { appOpen = false; await app.close(); } }; c.add(closeApp); // pg pools throw on a second end()
  const refused = [["TRUNCATE users CASCADE", /permission denied/], ["DELETE FROM audit_logs", /permission denied/], ["UPDATE audit_logs SET action = 'x.y'", /permission denied/], ["DELETE FROM admin_users", /permission denied/], ["INSERT INTO admin_users (email, password_hash) VALUES ('b@example.com','$argon2id$x')", /permission denied/],
    ["UPDATE installation SET installed_by = 'x'", /permission denied/], ["DROP TABLE users", /must be owner/], ["CREATE TABLE evil (id int)", /permission denied/], ["INSERT INTO schema_migrations (version, name, checksum) VALUES ('9999','x','y')", /permission denied/],
    ["ALTER TABLE users DISABLE TRIGGER ALL", /must be owner/], ["CREATE ROLE evil SUPERUSER", /permission denied/], ["SELECT pg_read_file('/etc/passwd')", /permission denied/]];
  for (const [sql, re] of refused) await assert.rejects(app.query(sql), re, sql);
  assert.equal((await app.one("SELECT count(*)::int AS n FROM users")).n, 1, "...but it can do its normal work");
  await app.query("INSERT INTO audit_logs (actor_type, action, outcome) VALUES ('system', 'test.ok', 'success')");
  await closeApp();
  // APP_ROLE is cluster-wide: if an assertion fails while it is SUPERUSER/has TRUNCATE, restore it so later tests do not run against a dangerous role
  c.add(async () => { await t.db.query(`ALTER ROLE ${APP_ROLE} NOSUPERUSER`); await grants.applyGrants(t.db, APP_ROLE); });
  await t.db.query(`ALTER ROLE ${APP_ROLE} SUPERUSER`); assert.ok((await grants.auditRole(t.db, APP_ROLE)).some((p) => /superuser/.test(p)));
  await t.db.query(`ALTER ROLE ${APP_ROLE} NOSUPERUSER`); await t.db.query(`GRANT TRUNCATE ON users TO ${APP_ROLE}`); assert.ok((await grants.auditRole(t.db, APP_ROLE)).some((p) => /TRUNCATE/.test(p)));
  await grants.applyGrants(t.db, APP_ROLE); assert.deepEqual(await grants.auditRole(t.db, APP_ROLE), [], "re-applying grants repairs drift");
}));

test("analytics: events are written by the services, rollups are idempotent, the report adds up", () => scoped(async (c) => {
  const { t, a } = await populated(c); const S = t.app.services;
  for (let i = 0; i < 3; i++) await S.analytics.record(t.appDb, "library.play", { props: { movie: (await t.db.one("SELECT id FROM movies")).id } });
  await S.analytics.record(t.appDb, "premium.promoted", { props: { wait_s: 40 } }); await S.analytics.record(t.appDb, "premium.promoted", { props: { wait_s: 80 } });
  const r1 = await S.analytics.rollup(2), r2 = await S.analytics.rollup(2); assert.ok(r1.rows > 0); assert.equal(r1.rows, r2.rows, "re-running the rollup does not duplicate");
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(Number((await t.db.one("SELECT value FROM analytics_daily WHERE day = $1 AND metric = 'library.play' AND dim = ''", [day])).value), 3);
  assert.equal(Number((await t.db.one("SELECT value FROM analytics_daily WHERE day = $1 AND metric = 'premium.queue_wait_s.avg'", [day])).value), 60);
  const rep = await a.get("/api/v1/admin/analytics?days=7"); assert.equal(rep.status, 200); assert.equal(rep.json.series.length, 7); assert.equal(rep.json.topMovies[0].title, "Backup Me"); assert.equal(rep.json.topMovies[0].plays, 3); assert.equal(rep.json.queueWait.avg_s, 60); assert.equal(rep.json.queueWait.max_s, 80);
  assert.equal(rep.json.series.at(-1)["library.play"], 3); assert.equal((await client(t.base).get("/api/v1/admin/analytics")).status, 401);
  assert.equal((await a.get("/api/v1/admin/analytics?days=abc")).status, 200, "bad input falls back to a default");
  await t.db.query("UPDATE analytics_events SET ts = now() - interval '400 days' WHERE type = 'premium.promoted'"); assert.equal(await S.analytics.purge(180), 2);
  const ov = await a.get("/api/v1/admin/overview"); assert.equal(ov.status, 200); assert.equal(ov.json.counts.users, 1); assert.equal(ov.json.counts.movies_draft, 1); assert.ok(ov.json.activity.length > 0);
}));
