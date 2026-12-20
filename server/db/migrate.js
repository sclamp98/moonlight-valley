"use strict";
/* Plain-SQL migration runner.

   * Files: server/db/migrations/NNNN_name.sql, applied in order, each recorded in schema_migrations with a checksum.
   * `up` is atomic: all pending migrations run in ONE transaction under a transaction-scoped advisory lock, so two
     runners racing (two deploys, two instances) cannot both apply, and a failure leaves nothing half-applied.
   * Applied migrations are never re-run. If an applied file's checksum changed, `up` refuses to do anything
     (edit-after-apply drift): add a new migration instead of editing an old one.
   * Line endings are normalised before hashing, so Windows/Git autocrlf cannot cause false drift.
   Use the DIRECT (non-pooled) connection string for migrations when you have one. */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MIGRATIONS_DIR = path.join(__dirname, "migrations");
const LOCK_KEY = "mv_schema_migrations";
const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

class MigrationError extends Error { constructor(code, message) { super(message); this.code = code; } }

function listMigrations(dir = MIGRATIONS_DIR) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const m = FILE_RE.exec(name); if (!m) continue;
    const sql = fs.readFileSync(path.join(dir, name), "utf8").replace(/\r\n?/g, "\n");
    out.push({ version: m[1], name: m[2], file: name, sql, checksum: crypto.createHash("sha256").update(sql).digest("hex") });
  }
  for (let i = 1; i < out.length; i++) if (out[i].version === out[i - 1].version) throw new MigrationError("duplicate_version", `Two migrations share version ${out[i].version}`);
  return out;
}

const ENSURE_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;

async function appliedRows(q) {
  try { return await q.rows("SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version"); }
  catch (e) { if (e && e.code === "42P01") return []; throw e; }
}

/** Read-only report: what is applied, what is pending, and any drift. */
async function status(db, dir) {
  const files = listMigrations(dir), applied = await appliedRows(db);
  const byV = new Map(applied.map((r) => [r.version, r]));
  const drift = files.filter((f) => byV.has(f.version) && byV.get(f.version).checksum !== f.checksum).map((f) => f.version);
  const unknown = applied.filter((r) => !files.some((f) => f.version === r.version)).map((r) => r.version);
  return { applied: applied.map((r) => r.version), pending: files.filter((f) => !byV.has(f.version)).map((f) => f.version), drift, unknown };
}

async function up(db, { dir, log = () => {} } = {}) {
  const files = listMigrations(dir);
  return db.tx(async (t) => {
    await t.query("SELECT pg_advisory_xact_lock(hashtext($1))", [LOCK_KEY]);
    await t.query(ENSURE_TABLE);
    const applied = await appliedRows(t), byV = new Map(applied.map((r) => [r.version, r]));
    for (const f of files) if (byV.has(f.version) && byV.get(f.version).checksum !== f.checksum) throw new MigrationError("drift", `Migration ${f.file} was edited after it was applied. Revert the edit and add a new migration instead.`);
    const pending = files.filter((f) => !byV.has(f.version));
    const newestApplied = applied.length ? applied[applied.length - 1].version : "0000";
    for (const f of pending) if (f.version < newestApplied) throw new MigrationError("out_of_order", `Migration ${f.file} is older than the newest applied migration (${newestApplied}).`);
    const ran = [];
    for (const f of pending) {
      log(`applying ${f.file}`);
      await t.query(f.sql);
      await t.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1,$2,$3)", [f.version, f.name, f.checksum]);
      ran.push(f.version);
    }
    return { ran, alreadyApplied: applied.map((r) => r.version) };
  }, { timeoutMs: 120000 });
}

module.exports = { listMigrations, status, up, MigrationError, MIGRATIONS_DIR };
