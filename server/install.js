"use strict";
/* Installation of the single administrator: create it, verify it, rotate its credentials.

   This is the ONLY way an admin account comes into existence (there is no registration endpoint). `install` runs in
   one transaction under an advisory lock: it refuses if any admin already exists, creates the admin AND the
   installation record together, and writes an audit entry. `verify` then re-reads everything from the database and
   checks the guarantees that make "exactly one admin" true (see the header of migration 0001). */
const { audit } = require("./audit");
const { REQUIRED_MIGRATION } = require("./db/schema-version");

class InstallError extends Error { constructor(code, message) { super(message); this.code = code; } }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function normalizeEmail(raw) {
  const e = String(raw || "").trim().toLowerCase();
  if (e.length < 3 || e.length > 254 || !EMAIL_RE.test(e)) throw new InstallError("bad_email", "Enter a valid administrator email address.");
  return e;
}

/** @param passwordHash  an already-stored hash string (argon2id / scrypt / legacy-scrypt) */
async function install(db, { email, passwordHash, installedBy = "install-script" }) {
  const e = normalizeEmail(email);
  if (typeof passwordHash !== "string" || !/^(\$argon2id\$|scrypt\$|legacy-scrypt\$)/.test(passwordHash)) throw new InstallError("bad_hash", "Password hash is missing or in an unknown format.");
  return db.tx(async (t) => {
    await t.query("SELECT pg_advisory_xact_lock(hashtext('mv_install'))");
    let v; try { v = await t.maybeOne("SELECT max(version) AS v FROM schema_migrations"); } catch (err) { if (err.code === "42P01") throw new InstallError("not_migrated", "Run the database migrations first."); throw err; }
    if (!v || !v.v || v.v < REQUIRED_MIGRATION) throw new InstallError("not_migrated", `Database schema is at ${v && v.v || "none"}; ${REQUIRED_MIGRATION} is required. Run the migrations first.`);
    const existing = (await t.one("SELECT count(*)::int AS n FROM admin_users")).n;
    if (existing > 0) throw new InstallError("already_installed", "An administrator already exists. Use the rotate-admin script to change its credentials.");
    const admin = await t.one("INSERT INTO admin_users (email, password_hash) VALUES ($1, $2) RETURNING id", [e, passwordHash]);
    await t.query("INSERT INTO installation (admin_user_id, schema_version, installed_by) VALUES ($1, $2, $3)", [admin.id, v.v, installedBy]);
    await audit(t, { actorType: "system", action: "system.install", outcome: "success", targetType: "admin_user", targetId: admin.id, meta: { email: e, hashScheme: passwordHash.split("$")[0] || passwordHash.split("$")[1] } });
    return { adminId: admin.id, email: e };
  });
}

/** Change the admin's email and/or password IN PLACE (the row, and so the installation record, stay intact) and revoke every session. */
async function rotate(db, { email, passwordHash, by = "rotate-script" }) {
  if (!email && !passwordHash) throw new InstallError("nothing_to_do", "Provide a new email and/or a new password.");
  const e = email ? normalizeEmail(email) : null;
  if (passwordHash && !/^(\$argon2id\$|scrypt\$|legacy-scrypt\$)/.test(passwordHash)) throw new InstallError("bad_hash", "Password hash is in an unknown format.");
  return db.tx(async (t) => {
    await t.query("SELECT pg_advisory_xact_lock(hashtext('mv_install'))");
    const a = await t.maybeOne("SELECT id FROM admin_users FOR UPDATE");
    if (!a) throw new InstallError("not_installed", "No administrator exists. Run the install script.");
    await t.query(
      `UPDATE admin_users SET email = COALESCE($2, email), password_hash = COALESCE($3, password_hash),
              failed_login_count = 0, locked_until = NULL, updated_at = now() WHERE id = $1`, [a.id, e, passwordHash || null]);
    const revoked = await t.query("UPDATE admin_sessions SET revoked_at = now(), revoked_reason = 'credentials_rotated' WHERE admin_user_id = $1 AND revoked_at IS NULL", [a.id]);
    await audit(t, { actorType: "system", actorId: by, action: "admin.credentials.rotate", targetType: "admin_user", targetId: a.id, meta: { emailChanged: !!e, passwordChanged: !!passwordHash, sessionsRevoked: revoked.rowCount } });
    return { adminId: a.id, sessionsRevoked: revoked.rowCount };
  });
}

const EXPECTED_TRIGGERS = {
  admin_users: ["admin_users_no_delete", "admin_users_no_truncate"],
  installation: ["installation_no_delete", "installation_no_truncate", "installation_pin_admin"],
  audit_logs: ["audit_logs_guard_rows", "audit_logs_guard_truncate"],
};

/** Re-read the database and check every guarantee. Never changes anything. level "error" = must fix, "warn" = advisory. */
async function verify(db) {
  const checks = [];
  const add = (name, ok, detail, level = "error") => checks.push({ name, ok: !!ok, level, detail: detail || "" });

  let mig = null;
  try { mig = (await db.maybeOne("SELECT max(version) AS v FROM schema_migrations")).v; } catch (e) { /* table missing */ }
  add("migrations applied", mig && mig >= REQUIRED_MIGRATION, `schema at ${mig || "none"}, required ${REQUIRED_MIGRATION}`);
  if (!mig || mig < REQUIRED_MIGRATION) return summarize(checks);

  const c = await db.one(
    `SELECT (SELECT count(*)::int FROM admin_users) AS admins, (SELECT count(*)::int FROM installation) AS installs,
            (SELECT admin_user_id FROM installation) AS inst_admin, (SELECT id FROM admin_users LIMIT 1) AS admin_id,
            (SELECT password_hash FROM admin_users LIMIT 1) AS hash`);
  add("exactly one administrator", c.admins === 1, `found ${c.admins}`);
  add("installation record present", c.installs === 1, `found ${c.installs}`);
  add("installation record points at the administrator", c.admins === 1 && c.inst_admin === c.admin_id, c.inst_admin ? "" : "no installation record");
  add("administrator has a usable password hash", typeof c.hash === "string" && /^(\$argon2id\$|scrypt\$|legacy-scrypt\$)/.test(c.hash), c.hash ? `scheme ${String(c.hash).split("$")[0] || String(c.hash).split("$")[1]}` : "none");

  const idx = await db.maybeOne("SELECT 1 AS x FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'admin_users' AND indexname = 'admin_users_single_row'");
  add("single-row unique index exists", !!idx, "");
  const trg = await db.rows(
    `SELECT c.relname AS tbl, t.tgname, t.tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname = ANY($1::text[])`, [Object.keys(EXPECTED_TRIGGERS)]);
  for (const [tbl, names] of Object.entries(EXPECTED_TRIGGERS)) {
    for (const n of names) { const t = trg.find((x) => x.tbl === tbl && x.tgname === n); add(`trigger ${n} enabled`, t && t.tgenabled === "O", t ? "" : "missing"); }
  }
  const role = await db.one(
    `SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su,
            has_table_privilege(current_user, 'admin_users', 'TRUNCATE') AS trunc, has_table_privilege(current_user, 'admin_users', 'DELETE') AS del`);
  add("application role is not a superuser", !role.su, `connected as ${role.u}`, "warn");
  add("application role cannot TRUNCATE/DELETE admin_users", !role.trunc && !role.del, "REVOKE TRUNCATE, DELETE on admin_users and installation FROM the application role", "warn");
  return summarize(checks);
}
function summarize(checks) { return { ok: checks.every((c) => c.ok || c.level === "warn"), checks }; }

module.exports = { install, rotate, verify, normalizeEmail, InstallError };
