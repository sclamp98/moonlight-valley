#!/usr/bin/env node
"use strict";
/* Database backup:  node server/scripts/backup.js [--dir=backups] [--encrypt]
   Uses DATABASE_URL_DIRECT (or DATABASE_URL). --encrypt needs SECRETS_ENCRYPTION_KEY. Records the run in backup_log. */
const cli = require("./_cli");
const { load } = require("../config");
const ops = require("../ops/backup");
(async () => {
  const { flags } = cli.parseArgs(process.argv.slice(2)); const cfg = load(process.env);
  const url = cfg.databaseUrlDirect || cfg.databaseUrl; if (!url) cli.fail("DATABASE_URL_DIRECT or DATABASE_URL is required");
  if (flags.encrypt && !cfg.keys) cli.fail("--encrypt needs SECRETS_ENCRYPTION_KEY");
  const db = cli.openDb(); let res;
  try {
    res = await ops.backup({ url, dir: flags.dir || "backups", encryptKey: flags.encrypt ? ops.backupKey(Buffer.from(cfg.keys.secrets)) : null, log: console.log });
    await ops.logRun(db, "backup", { ok: true, file: res.file, manifest: res.manifest });
    console.log(`Backup OK: ${res.file}\n  sha256 ${res.manifest.sha256}\n  schema ${res.manifest.schemaVersion}, tables ${Object.keys(res.manifest.tableRows).length}${flags.encrypt ? "" : "\n  NOTE: not encrypted: protect this file like a password."}`);
  } catch (e) { try { await ops.logRun(db, "backup", { ok: false, note: e.message }); } catch (x) { /* ignore */ } cli.fail(e.message); } finally { await db.close(); }
})();
