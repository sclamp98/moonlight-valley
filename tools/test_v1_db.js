"use strict";
/* Phase 0 — migrations and database integrity, on a REAL PostgreSQL server (local, not Neon).
   Includes raw-SQL attempts to break the guarantees, because the application is not the only thing that can write. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { startPostgres } = require("./lib/pg-harness");
const { createDb } = require("../server/db/pool");
const migrate = require("../server/db/migrate");
const { install, verify, rotate, InstallError } = require("../server/install");
const { inspect } = require("../server/install-state");
const pw = require("../server/auth/password");

let pg;
test.before(async () => { pg = await startPostgres(); });
test.after(async () => { if (pg) await pg.stop(); });

async function freshDb(opts = {}) {
  const url = await pg.createDatabase("db");
  const db = createDb({ connectionString: url, max: 10 });
  if (opts.migrate !== false) await migrate.up(db);
  return { db, url };
}
const rejects = (p, re) => assert.rejects(p, (e) => (re ? re.test(String(e.message)) || re.test(String(e.code)) : true));
const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g";

test("migrations: apply on an empty database, then a second run applies nothing", async () => {
  const { db } = await freshDb({ migrate: false });
  const first = await migrate.up(db);
  const ALL = migrate.listMigrations().map((m) => m.version);
  assert.deepEqual(first.ran, ALL);
  const second = await migrate.up(db);
  assert.deepEqual(second.ran, []);
  const st = await migrate.status(db);
  assert.deepEqual(st, { applied: ALL, pending: [], drift: [], unknown: [] });
  await db.close();
});

test("migrations: two runners racing apply exactly once and neither errors", async () => {
  const { db } = await freshDb({ migrate: false });
  const [a, b] = await Promise.all([migrate.up(db), migrate.up(db)]);
  const N = migrate.listMigrations().length;
  assert.equal(a.ran.length + b.ran.length, N, "every migration applied exactly once across both runners");
  assert.equal((await db.one("SELECT count(*)::int AS n FROM schema_migrations")).n, N);
  await db.close();
});

test("migrations: an edited-after-applied file is refused (drift), and nothing runs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mv-mig-"));
  fs.writeFileSync(path.join(dir, "0001_a.sql"), "CREATE TABLE t1 (id int);");
  const { db } = await freshDb({ migrate: false });
  await migrate.up(db, { dir });
  fs.writeFileSync(path.join(dir, "0001_a.sql"), "CREATE TABLE t1 (id int, extra int);");
  fs.writeFileSync(path.join(dir, "0002_b.sql"), "CREATE TABLE t2 (id int);");
  await assert.rejects(migrate.up(db, { dir }), (e) => e.code === "drift");
  assert.equal((await db.maybeOne("SELECT to_regclass('t2') AS r")).r, null, "the pending migration must not have run");
  assert.deepEqual((await migrate.status(db, dir)).drift, ["0001"]);
  await db.close();
});

test("migrations: a failing migration rolls back everything in that run", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mv-mig-"));
  fs.writeFileSync(path.join(dir, "0001_ok.sql"), "CREATE TABLE ok1 (id int);");
  fs.writeFileSync(path.join(dir, "0002_bad.sql"), "CREATE TABLE ok2 (id int); SELECT 1/0;");
  const { db } = await freshDb({ migrate: false });
  await assert.rejects(migrate.up(db, { dir }));
  assert.equal((await db.maybeOne("SELECT to_regclass('ok1') AS r")).r, null);
  assert.equal((await db.maybeOne("SELECT to_regclass('ok2') AS r")).r, null);
  await db.close();
});

test("migrations: CRLF line endings do not count as drift", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mv-mig-"));
  fs.writeFileSync(path.join(dir, "0001_a.sql"), "CREATE TABLE t1 (id int);\n-- c\n");
  const { db } = await freshDb({ migrate: false });
  await migrate.up(db, { dir });
  fs.writeFileSync(path.join(dir, "0001_a.sql"), "CREATE TABLE t1 (id int);\r\n-- c\r\n");
  assert.deepEqual((await migrate.up(db, { dir })).ran, []);
  await db.close();
});

test("one admin: a second admin row is impossible, even with raw SQL", async () => {
  const { db } = await freshDb();
  await db.query("INSERT INTO admin_users (email, password_hash) VALUES ('a@example.com', $1)", [HASH]);
  await rejects(db.query("INSERT INTO admin_users (email, password_hash) VALUES ('b@example.com', $1)", [HASH]), /admin_users_single_row|unique/i);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM admin_users")).n, 1);
  await db.close();
});

test("one admin: the account cannot be deleted or truncated, and malformed rows are refused", async () => {
  const { db } = await freshDb();
  await install(db, { email: "admin@example.com", passwordHash: HASH });
  await rejects(db.query("DELETE FROM admin_users"), /not allowed|restrict/i);
  await rejects(db.query("TRUNCATE admin_users CASCADE"), /not allowed|restrict/i);
  await rejects(db.query("DELETE FROM installation"), /not allowed|restrict/i);
  await rejects(db.query("TRUNCATE installation"), /not allowed|restrict/i);
  await rejects(db.query("INSERT INTO admin_users (email, password_hash) VALUES ('UPPER@Example.com', $1)", [HASH]), /check|unique/i);   // must be lower-case (and a second row anyway)
  await rejects(db.query("UPDATE admin_users SET password_hash = 'plaintext'"), /admin_users_hash_scheme|check/i);
  await rejects(db.query("UPDATE admin_users SET email = 'Not Lower@x.com'"), /admin_users_email_shape|check/i);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM admin_users")).n, 1);
  await db.close();
});

test("installation: singleton, pinned to the admin, and the admin id cannot be changed or re-pointed", async () => {
  const { db } = await freshDb();
  const { adminId } = await install(db, { email: "admin@example.com", passwordHash: HASH });
  await rejects(db.query("INSERT INTO installation (singleton, admin_user_id, schema_version) VALUES (false, $1, '0001')", [adminId]), /check|violates/i);
  await rejects(db.query("INSERT INTO installation (admin_user_id, schema_version) VALUES ($1, '0001')", [adminId]), /unique|duplicate|primary/i);
  await rejects(db.query("UPDATE installation SET admin_user_id = gen_random_uuid()"), /cannot be changed|foreign|restrict/i);
  await rejects(db.query("UPDATE admin_users SET id = gen_random_uuid()"), /foreign|restrict|violates/i);
  await db.close();
});

test("install: creates admin + installation atomically, then refuses a second install", async () => {
  const { db } = await freshDb();
  const r = await install(db, { email: " Admin@Example.com ", passwordHash: HASH });
  assert.equal(r.email, "admin@example.com");
  await assert.rejects(install(db, { email: "other@example.com", passwordHash: HASH }), (e) => e instanceof InstallError && e.code === "already_installed");
  assert.equal((await db.one("SELECT count(*)::int AS n FROM admin_users")).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM installation")).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM audit_logs WHERE action = 'system.install'")).n, 1);
  await db.close();
});

test("install: concurrent installers create exactly one admin", async () => {
  const { db } = await freshDb();
  const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => install(db, { email: `a${i}@example.com`, passwordHash: HASH })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected" && r.reason.code === "already_installed").length, 5);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM admin_users")).n, 1);
  await db.close();
});

test("install: refuses bad input and an un-migrated database; rolls back completely on failure", async () => {
  const { db } = await freshDb({ migrate: false });
  await assert.rejects(install(db, { email: "a@example.com", passwordHash: HASH }), (e) => e.code === "not_migrated");
  await migrate.up(db);
  await assert.rejects(install(db, { email: "not-an-email", passwordHash: HASH }), (e) => e.code === "bad_email");
  await assert.rejects(install(db, { email: "a@example.com", passwordHash: "plain" }), (e) => e.code === "bad_hash");
  assert.equal((await db.one("SELECT count(*)::int AS n FROM admin_users")).n, 0);
  await db.close();
});

test("verify-install: healthy installation passes; every damage mode is detected", async () => {
  const { db } = await freshDb();
  assert.equal((await verify(db)).checks.find((c) => c.name === "exactly one administrator").ok, false, "before install: zero admins");
  await install(db, { email: "admin@example.com", passwordHash: HASH });
  const ok = await verify(db);
  assert.equal(ok.ok, true, JSON.stringify(ok.checks.filter((c) => !c.ok)));
  assert.equal((await inspect(db)).state, "ok");

  // Damage 1: the owner disables a protection trigger and removes the installation record.
  await db.query("ALTER TABLE installation DISABLE TRIGGER installation_no_delete");
  await db.query("DELETE FROM installation");
  let v = await verify(db);
  assert.equal(v.ok, false);
  assert.equal(v.checks.find((c) => c.name === "installation record present").ok, false);
  assert.equal(v.checks.find((c) => c.name === "trigger installation_no_delete enabled").ok, false);
  assert.equal((await inspect(db)).state, "integrity_error");

  // Damage 2: the unique index is dropped and a second admin sneaks in.
  await db.query("DROP INDEX admin_users_single_row");
  await db.query("INSERT INTO admin_users (email, password_hash) VALUES ('second@example.com', $1)", [HASH]);
  v = await verify(db);
  assert.equal(v.checks.find((c) => c.name === "exactly one administrator").ok, false);
  assert.equal(v.checks.find((c) => c.name === "single-row unique index exists").ok, false);
  const st = await inspect(db);
  assert.equal(st.ok, false);
  assert.match(st.problems.join(" "), /exactly 1 administrator/);
  await db.close();
});

test("verify-install: warns when the application role is a superuser or can truncate", async () => {
  const { db } = await freshDb();
  await install(db, { email: "admin@example.com", passwordHash: HASH });
  const v = await verify(db);
  const warn = v.checks.filter((c) => c.level === "warn");
  assert.equal(warn.length, 2);
  assert.ok(warn.every((c) => c.ok === false), "test server connects as a superuser, so both advisories must fire");
  assert.equal(v.ok, true, "advisories never fail the installation");
  await db.close();
});

test("rotate: changes credentials in place, keeps the same admin row, resets lockout and revokes sessions", async () => {
  const { db } = await freshDb();
  const { adminId } = await install(db, { email: "admin@example.com", passwordHash: HASH });
  await db.query("UPDATE admin_users SET failed_login_count = 9, locked_until = now() + interval '1 hour'");
  await db.query("INSERT INTO admin_sessions (admin_user_id, token_hash, csrf_token, expires_at, idle_expires_at) VALUES ($1, decode(repeat('ab', 32), 'hex'), 'c', now() + interval '1 hour', now() + interval '1 hour')", [adminId]);
  const newHash = await pw.hashPassword("another strong passphrase 77");
  const r = await rotate(db, { email: "new@example.com", passwordHash: newHash });
  assert.equal(r.adminId, adminId); assert.equal(r.sessionsRevoked, 1);
  const a = await db.one("SELECT * FROM admin_users");
  assert.equal(a.id, adminId); assert.equal(a.email, "new@example.com"); assert.equal(a.failed_login_count, 0); assert.equal(a.locked_until, null); assert.equal(a.password_hash, newHash);
  assert.equal((await verify(db)).ok, true);
  await db.close();
});

test("audit log: append-only (UPDATE, DELETE, TRUNCATE refused) except a retention job that opts in", async () => {
  const { db } = await freshDb();
  await db.query("INSERT INTO audit_logs (actor_type, action, outcome) VALUES ('system', 'test.event', 'success')");
  await rejects(db.query("UPDATE audit_logs SET outcome = 'failure'"), /append-only/);
  await rejects(db.query("DELETE FROM audit_logs"), /append-only/);
  await rejects(db.query("TRUNCATE audit_logs"), /append-only/);
  await rejects(db.query("INSERT INTO audit_logs (actor_type, action, outcome) VALUES ('hacker', 'x.y', 'success')"), /check/i);
  await rejects(db.query("INSERT INTO audit_logs (actor_type, action, outcome) VALUES ('system', 'Bad Action', 'success')"), /check/i);
  await db.tx(async (t) => { await t.query("SET LOCAL mv.audit_purge = 'on'"); const r = await t.query("DELETE FROM audit_logs"); assert.equal(r.rowCount, 1); });
  assert.equal((await db.one("SELECT count(*)::int AS n FROM audit_logs")).n, 0);
  await db.close();
});

test("system_settings: key format enforced", async () => {
  const { db } = await freshDb();
  await db.query("INSERT INTO system_settings (key, value) VALUES ('premium.capacity', '5')");
  await rejects(db.query("INSERT INTO system_settings (key, value) VALUES ('NoNamespace', '1')"), /check/i);
  await rejects(db.query("INSERT INTO system_settings (key, value) VALUES ('has space.x', '1')"), /check/i);
  await db.close();
});

test("rate limiter: 60 parallel hits count exactly; the window rolls over", async () => {
  const { db } = await freshDb();
  const { hit } = require("../server/services/ratelimit");
  const results = await Promise.all(Array.from({ length: 60 }, () => hit(db, "k1", [50, 60])));
  assert.equal(results.filter((r) => r.ok).length, 50);
  assert.equal(results.filter((r) => !r.ok).length, 10);
  assert.equal(Math.max(...results.map((r) => r.hits)), 60);
  await db.query("UPDATE rate_limits SET window_start = now() - interval '2 minutes' WHERE key = 'k1'");
  assert.deepEqual((await hit(db, "k1", [50, 60])).hits, 1, "an expired window starts again at 1");
  await db.close();
});

test("transactions: serialization failures and deadlocks are retried automatically", async () => {
  const { db } = await freshDb();
  await db.query("CREATE TABLE ctr (id int PRIMARY KEY, n int); INSERT INTO ctr VALUES (1, 0)");
  await Promise.all(Array.from({ length: 20 }, () => db.tx(async (t) => {
    const r = await t.one("SELECT n FROM ctr WHERE id = 1");
    await new Promise((x) => setTimeout(x, 5));
    await t.query("UPDATE ctr SET n = $1 WHERE id = 1", [r.n + 1]);
  }, { isolation: "SERIALIZABLE", retries: 40 })));
  assert.equal((await db.one("SELECT n FROM ctr")).n, 20, "no lost updates under SERIALIZABLE with retry");
  await db.close();
});
