#!/usr/bin/env node
"use strict";
/* Create/refresh the least-privilege application role and print the connection settings to use for DATABASE_URL.
     node server/scripts/db-roles.js --role mv_app --password-stdin     (run as the database OWNER, DATABASE_URL_DIRECT)
   The password is read from stdin so it never lands in shell history or the process list. */
const cli = require("./_cli");
const { createRole, applyGrants, auditRole } = require("../db/grants");
(async () => {
  const a = cli.parseArgs(process.argv.slice(2)).flags;
  const role = a.role || process.env.MV_APP_ROLE || "mv_app";
  const password = a["password-stdin"] ? (await cli.readStdin() || "") : null;
  const db = cli.openDb();
  try {
    await createRole(db, role, password);
    await applyGrants(db, role);
    const problems = await auditRole(db, role);
    console.log(problems.length ? "Role audit found problems:\n  " + problems.join("\n  ") : `OK: role "${role}" exists with least-privilege grants.`);
    process.exitCode = problems.length ? 1 : 0;
  } finally { await db.close(); }
})().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
