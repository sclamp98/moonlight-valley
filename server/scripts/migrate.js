#!/usr/bin/env node
"use strict";
/* node server/scripts/migrate.js up       apply pending migrations (atomic, locked, drift-checked)
   node server/scripts/migrate.js status   show applied / pending / drift without changing anything */
const { openDb, fail } = require("./_cli");
const migrate = require("../db/migrate");

(async () => {
  const cmd = process.argv[2] || "status";
  if (!["up", "status"].includes(cmd)) fail("usage: migrate.js up|status");
  const db = openDb();
  try {
    if (cmd === "status") { console.log(JSON.stringify(await migrate.status(db), null, 2)); return; }
    const r = await migrate.up(db, { log: (m) => console.log("  " + m) });
    console.log(r.ran.length ? `Applied: ${r.ran.join(", ")}` : "Nothing to apply: the database is up to date.");
    const role = process.env.MV_APP_ROLE;                      // keep the application role's grants in step with the schema
    if (role) { const g = require("../db/grants"); await g.applyGrants(db, role); console.log(`Grants refreshed for role "${role}".`); }
  } catch (e) { fail(e.code && e.code.length > 5 ? e.message : `${e.message}`); } finally { await db.close(); }
})();
