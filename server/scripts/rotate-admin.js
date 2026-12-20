#!/usr/bin/env node
"use strict";
/* Change the administrator's email and/or password IN PLACE and sign out every session.
   There is deliberately no web "forgot password": recovery is this script, run by whoever controls the database.
     printf '%s' "$NEW_PASSWORD" | node server/scripts/rotate-admin.js --password-stdin [--email=new@example.com]
     node server/scripts/rotate-admin.js --email=new@example.com */
const { parseArgs, openDb, readStdin, fail } = require("./_cli");
const pw = require("../auth/password");
const { rotate, verify, InstallError } = require("../install");

(async () => {
  const { flags } = parseArgs(process.argv.slice(2));
  let hash = null;
  if (flags["password-stdin"]) {
    const p = await readStdin(); if (p === null) fail("--password-stdin needs the password piped in on stdin.");
    const problem = pw.checkPasswordPolicy(p); if (problem) fail(problem);
    hash = await pw.hashPassword(p);
  }
  const db = openDb();
  try {
    const r = await rotate(db, { email: flags.email && flags.email !== true ? flags.email : null, passwordHash: hash });
    console.log(`Credentials updated. Sessions signed out: ${r.sessionsRevoked}.`);
    const v = await verify(db); if (!v.ok) fail("Post-rotation verification FAILED.");
    console.log("Installation verified.");
  } catch (e) { fail(e instanceof InstallError ? e.message : "Rotation failed: " + String(e.message).slice(0, 200)); } finally { await db.close(); }
})();
