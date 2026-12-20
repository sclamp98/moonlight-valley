"use strict";
/* Least-privilege application role.

   The API must never connect as the database owner or a superuser. This module creates (optionally) a LOGIN role with
   no superuser/createdb/createrole rights and grants exactly what the running application needs:
     * SELECT/INSERT/UPDATE/DELETE on ordinary tables
     * NO TRUNCATE anywhere, NO DDL, schema_migrations is read-only
     * the guarded tables stay guarded even against this role:
         admin_users      SELECT, UPDATE         (login counters; the admin is created/rotated by the owner-run scripts)
         installation     SELECT
         audit_logs       SELECT, INSERT         (append-only)
   Run again after every migration (migrate.js does it when MV_APP_ROLE is set). Idempotent. */
const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
const quote = (s) => '"' + String(s).replace(/"/g, '""') + '"';

const RESTRICTED = {
  admin_users: "SELECT, UPDATE",
  installation: "SELECT",
  audit_logs: "SELECT, INSERT",
  schema_migrations: "SELECT",
};

async function createRole(db, role, password) {
  if (!IDENT.test(role)) throw new Error("invalid role name");
  const exists = await db.maybeOne("SELECT 1 AS x FROM pg_roles WHERE rolname = $1", [role]);
  if (!exists) await db.query(`CREATE ROLE ${quote(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`);
  if (password) {
    // CREATE/ALTER ROLE cannot take bind parameters: quote the literal safely.
    await db.query(`ALTER ROLE ${quote(role)} PASSWORD '${String(password).replace(/'/g, "''")}'`);
  }
}

async function applyGrants(db, role, { schema = "public" } = {}) {
  if (!IDENT.test(role)) throw new Error("invalid role name");
  const R = quote(role), S = quote(schema);
  const dbname = (await db.one("SELECT current_database() AS d")).d;
  await db.query(`GRANT CONNECT ON DATABASE ${quote(dbname)} TO ${R}`);
  await db.query(`GRANT USAGE ON SCHEMA ${S} TO ${R}`);
  await db.query(`REVOKE CREATE ON SCHEMA ${S} FROM ${R}`);
  await db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${S} FROM ${R}`);
  await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${S} TO ${R}`);
  await db.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${S} TO ${R}`);
  await db.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${S} TO ${R}`);
  for (const [table, privs] of Object.entries(RESTRICTED)) {
    const t = await db.maybeOne("SELECT to_regclass($1) AS r", [`${schema}.${table}`]);
    if (!t || !t.r) continue;
    await db.query(`REVOKE ALL ON ${S}.${quote(table)} FROM ${R}`);
    await db.query(`GRANT ${privs} ON ${S}.${quote(table)} TO ${R}`);
  }
  return { role, restricted: Object.keys(RESTRICTED) };
}

/** What the role can do that it should not (empty list = good). Used by verify-install and the tests. */
async function auditRole(db, role) {
  const problems = [];
  const r = await db.maybeOne("SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = $1", [role]);
  if (!r) return ["role does not exist"];
  if (r.rolsuper) problems.push("role is a superuser");
  if (r.rolcreatedb) problems.push("role can create databases");
  if (r.rolcreaterole) problems.push("role can create roles");
  if (r.rolbypassrls) problems.push("role bypasses row security");
  if (r.rolreplication) problems.push("role has replication rights");
  const t = await db.rows(`SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = $1 AND table_schema = 'public' AND privilege_type IN ('TRUNCATE','REFERENCES','TRIGGER')`, [role]);
  for (const x of t) problems.push(`role has ${x.privilege_type} on ${x.table_name}`);
  for (const [table, privs] of Object.entries(RESTRICTED)) {
    const allowed = new Set(privs.split(",").map((x) => x.trim()));
    const g = await db.rows(`SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = $1 AND table_name = $2`, [role, table]);
    for (const x of g) if (!allowed.has(x.privilege_type)) problems.push(`role has ${x.privilege_type} on ${table}`);
  }
  const own = await db.rows(`SELECT c.relname FROM pg_class c JOIN pg_roles o ON o.oid = c.relowner WHERE o.rolname = $1 AND c.relkind = 'r'`, [role]);
  for (const x of own) problems.push(`role owns table ${x.relname}`);
  return problems;
}

module.exports = { createRole, applyGrants, auditRole, RESTRICTED };
