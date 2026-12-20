#!/usr/bin/env node
"use strict";
/* Read-only check of the installation guarantees (exactly one admin, installation record, triggers, role advisories).
   Exit code 0 = healthy, 1 = a required check failed. Safe to run any time, including from monitoring. */
const { openDb, fail } = require("./_cli");
const { verify } = require("../install");

(async () => {
  const db = openDb();
  try {
    const v = await verify(db);
    for (const c of v.checks) console.log(`${c.ok ? "PASS" : c.level === "warn" ? "WARN" : "FAIL"}  ${c.name}${c.detail && !c.ok ? " — " + c.detail : ""}`);
    process.exitCode = v.ok ? 0 : 1;
  } catch (e) { fail("Could not verify: " + String(e.message).slice(0, 200)); } finally { await db.close(); }
})();
