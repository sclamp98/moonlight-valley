"use strict";
/* Shared helpers for the command-line scripts. Not a script itself. */
const { createDb } = require("../db/pool");

function parseArgs(argv) {
  const flags = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const [k, v] = a.slice(2).split("=", 2); flags[k] = v === undefined ? true : v; } else rest.push(a);
  }
  return { flags, rest };
}

/** Scripts use the DIRECT (non-pooled) connection when one is configured. */
function openDb(env = process.env) {
  const url = String(env.DATABASE_URL_DIRECT || env.DATABASE_URL || "").trim();
  if (!/^postgres(ql)?:\/\//i.test(url)) { console.error("DATABASE_URL (or DATABASE_URL_DIRECT) is not set to a postgres:// connection string."); process.exit(2); }
  return createDb({ connectionString: url, max: 2 });
}

/** The whole of stdin, trimmed of one trailing newline only (a password may legitimately contain spaces). */
async function readStdin() {
  if (process.stdin.isTTY) return null;
  const chunks = []; for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

function fail(msg, code = 1) { console.error("ERROR: " + msg); process.exit(code); }

module.exports = { parseArgs, openDb, readStdin, fail };
