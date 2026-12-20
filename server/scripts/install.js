#!/usr/bin/env node
"use strict";
/* Create the ONE administrator, then verify the installation.

   Email:     --email=you@example.com   (or ADMIN_EMAIL)
   Password (pick one, never as a command-line argument):
     a) import the existing hash:  MV_ADMIN_PASSWORD_HASH=salt:hash   (the current admin password keeps working;
        it is upgraded to argon2id the first time you sign in)
     b) new password on stdin:     printf '%s' "$PASSWORD" | node server/scripts/install.js --email=... --password-stdin
   Optional:  --check-password-stdin   (with a): read your password from stdin and confirm the imported hash matches it
   Run `migrate.js up` first. Refuses to run if an administrator already exists. */
const { parseArgs, openDb, readStdin, fail } = require("./_cli");
const pw = require("../auth/password");
const { install, verify, InstallError } = require("../install");

(async () => {
  const { flags } = parseArgs(process.argv.slice(2));
  const email = flags.email || process.env.ADMIN_EMAIL;
  if (!email || email === true) fail("Provide the administrator email with --email=… or ADMIN_EMAIL.");

  let stored = null;
  if (flags["password-stdin"]) {
    const p = await readStdin(); if (p === null) fail("--password-stdin needs the password piped in on stdin.");
    const problem = pw.checkPasswordPolicy(p); if (problem) fail(problem);
    stored = await pw.hashPassword(p);
  } else {
    stored = pw.importLegacyHash(process.env.MV_ADMIN_PASSWORD_HASH);
    if (!stored) fail("Set MV_ADMIN_PASSWORD_HASH to your existing salt:hash value, or pipe a new password with --password-stdin.");
    if (flags["check-password-stdin"]) {
      const p = await readStdin(); if (p === null) fail("--check-password-stdin needs the password piped in on stdin.");
      if (!(await pw.verifyPassword(stored, p))) fail("That password does NOT match MV_ADMIN_PASSWORD_HASH. Nothing was installed.");
      console.log("Password check: the imported hash matches the password you supplied.");
    }
  }

  const db = openDb();
  try {
    const r = await install(db, { email, passwordHash: stored });
    console.log(`Administrator created: ${r.email}`);
    const v = await verify(db);
    for (const c of v.checks) console.log(`  ${c.ok ? "PASS" : c.level === "warn" ? "WARN" : "FAIL"}  ${c.name}${c.detail && !c.ok ? " — " + c.detail : ""}`);
    if (!v.ok) fail("Installation verification FAILED.");
    console.log("Installation verified.");
  } catch (e) { fail(e instanceof InstallError ? e.message : "Installation failed: " + String(e.message).slice(0, 200)); } finally { await db.close(); }
})();
