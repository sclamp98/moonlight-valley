"use strict";
/* Is this installation healthy enough to let anyone sign in as admin?

   The API FAILS CLOSED: unless the database has been migrated to the schema this code needs AND contains exactly one
   admin_users row AND an installation record pointing at that row, admin login and every admin route answer
   503 "not_installed". This covers the one thing SQL cannot declare ("at least one admin exists").

   The result is cached very briefly (a healthy state for 5 s, an unhealthy one for 1 s) to keep it off the hot path. */
const { REQUIRED_MIGRATION } = require("./db/schema-version");

async function inspect(db) {
  const problems = [];
  let migration = null, adminCount = null, installation = null;
  try {
    const m = await db.maybeOne("SELECT max(version) AS v FROM schema_migrations");
    migration = m ? m.v : null;
  } catch (e) { if (e && e.code === "42P01") return { ok: false, state: "schema_missing", problems: ["schema_migrations table is missing: run the migrations"], migration: null, adminCount: null }; throw e; }
  if (!migration || migration < REQUIRED_MIGRATION) problems.push(`schema is at ${migration || "none"} but this version needs ${REQUIRED_MIGRATION}: run the migrations`);
  if (problems.length) return { ok: false, state: "schema_outdated", problems, migration, adminCount: null };

  const r = await db.one(
    `SELECT (SELECT count(*)::int FROM admin_users) AS admins,
            (SELECT admin_user_id FROM installation) AS installed_admin,
            (SELECT id FROM admin_users LIMIT 1) AS the_admin,
            (SELECT installed_at FROM installation) AS installed_at`);
  adminCount = r.admins; installation = r.installed_admin ? { adminUserId: r.installed_admin, installedAt: r.installed_at } : null;
  if (adminCount === 0) problems.push("no administrator exists: run the install script");
  else if (adminCount !== 1) problems.push(`expected exactly 1 administrator but found ${adminCount}`);
  if (!installation) problems.push("the installation record is missing");
  else if (adminCount === 1 && installation.adminUserId !== r.the_admin) problems.push("the installation record does not point at the administrator");
  const state = problems.length ? (adminCount === 0 && !installation ? "not_installed" : "integrity_error") : "ok";
  return { ok: !problems.length, state, problems, migration, adminCount, installation };
}

function createInstallState(db, { okTtlMs = 5000, badTtlMs = 1000 } = {}) {
  let cached = null, at = 0;
  return {
    async check({ fresh = false } = {}) {
      const ttl = cached && cached.ok ? okTtlMs : badTtlMs;
      if (!fresh && cached && Date.now() - at < ttl) return cached;
      cached = await inspect(db); at = Date.now(); return cached;
    },
    invalidate() { cached = null; },
  };
}

module.exports = { inspect, createInstallState };
