#!/usr/bin/env node
"use strict";
/* Restore a backup into a NEW, EMPTY database:
     node server/scripts/restore.js --file=backups/mv-....dump --target=postgres://.../new_db [--encrypted-with-env]
   Refuses to touch the live DATABASE_URL, a non-empty target, or a file whose checksum doesn't match its manifest.
   Drill (no target needed, uses a temporary database and drops it):
     node server/scripts/restore.js --file=... --verify --admin-url=postgres://.../postgres */
const cli = require("./_cli");
const { load } = require("../config");
const ops = require("../ops/backup");
(async () => {
  const { flags } = cli.parseArgs(process.argv.slice(2)); const cfg = load(process.env);
  if (!flags.file) cli.fail("usage: restore.js --file=<backup> (--target=<url> | --verify --admin-url=<url>)");
  const decryptKey = cfg.keys ? ops.backupKey(Buffer.from(cfg.keys.secrets)) : null;
  try {
    const r = flags.verify
      ? await ops.verifyRestore({ file: flags.file, adminUrl: flags["admin-url"] || cli.fail("--admin-url is required with --verify"), decryptKey, log: console.log })
      : await ops.restore({ file: flags.file, targetUrl: flags.target || cli.fail("--target is required"), liveUrl: cfg.databaseUrl || null, decryptKey, log: console.log });
    if (flags.verify && process.env.DATABASE_URL) { const db = cli.openDb(); try { await ops.logRun(db, "restore_test", { ok: r.ok, file: flags.file, note: r.problems.join("; ") }); } finally { await db.close(); } }
    console.log(r.ok ? "Restore verified: schema, administrator and every table's row count match the manifest." : "RESTORE PROBLEMS:\n  " + r.problems.join("\n  "));
    process.exitCode = r.ok ? 0 : 1;
  } catch (e) { cli.fail(e.message); }
})();
