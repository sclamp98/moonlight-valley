"use strict";
/* Backup and restore for the PostgreSQL database (logical dumps with pg_dump/pg_restore).

   backup()  -> <dir>/mv-<UTC timestamp>.dump[.enc] + .manifest.json (sha256, schema version, per-table row counts)
   restore() -> verifies the checksum, restores into an EXPLICIT, EMPTY target database, then verifies the result
                (schema version, row counts, exactly one administrator).
   verifyRestore() -> restores into a throw-away database and drops it: the "does my backup actually work" drill.

   Safety rules: restore never targets the live DATABASE_URL, refuses a non-empty target, and a changed/corrupt file is
   refused before pg_restore runs. Backups contain password hashes and sealed secrets: use --encrypt (AES-256-GCM, key derived
   from SECRETS_ENCRYPTION_KEY) for anything that leaves the server, and store them like secrets. On Neon, ALSO use its
   point-in-time restore / branches: this is the portable, provider-independent second layer. */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { pipeline } = require("stream/promises");
const { Client } = require("pg");
const { deriveKey } = require("../util/crypto");

function findBin(name) {
  const dirs = [];
  if (process.env.PG_BIN) dirs.push(process.env.PG_BIN);
  const base = "/usr/lib/postgresql";
  if (fs.existsSync(base)) for (const v of fs.readdirSync(base).filter((x) => /^\d+$/.test(x)).sort((a, b) => +b - +a)) dirs.push(path.join(base, v, "bin"));
  const file = process.platform === "win32" ? name + ".exe" : name;   // Windows binaries carry .exe; without this PG_BIN was ignored there
  for (const d of dirs) if (fs.existsSync(path.join(d, file))) return path.join(d, file);
  return name;                                                         // fall back to PATH
}
/** Connection settings as environment variables, so the password never appears in the process list. */
function pgEnv(url) {
  const u = new URL(url);
  const env = { ...process.env, PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username), PGDATABASE: decodeURIComponent(u.pathname.slice(1)) };
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password); else delete env.PGPASSWORD;
  const ssl = u.searchParams.get("sslmode"); if (ssl) env.PGSSLMODE = ssl;
  return env;
}
function run(cmd, args, env) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] }); let err = "", out = "";
    p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { err += d; });
    p.on("error", (e) => reject(new Error(`${path.basename(cmd)} could not start: ${e.message}`)));
    p.on("close", (code) => (code === 0 ? resolve({ out, err }) : reject(new Error(`${path.basename(cmd)} failed (${code}): ${err.trim().split("\n").slice(-3).join(" | ").slice(0, 400)}`))));
  });
}
const sha256File = (f) => new Promise((res, rej) => { const h = crypto.createHash("sha256"); fs.createReadStream(f).on("data", (d) => h.update(d)).on("end", () => res(h.digest("hex"))).on("error", rej); });
const backupKey = (masterKey) => deriveKey(masterKey, "mv/backup/v1");

async function encryptFile(src, dst, key) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", key, iv); const out = fs.createWriteStream(dst, { mode: 0o600 });
  out.write(Buffer.concat([Buffer.from("MVB1"), iv]));
  await pipeline(fs.createReadStream(src), c, out, { end: false }); out.write(c.getAuthTag()); await new Promise((r) => out.end(r));
}
async function decryptFile(src, dst, key) {
  const st = fs.statSync(src); if (st.size < 4 + 12 + 16) throw new Error("encrypted backup is truncated");
  const fd = fs.openSync(src, "r"); const head = Buffer.alloc(16), tag = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0); fs.readSync(fd, tag, 0, 16, st.size - 16); fs.closeSync(fd);
  if (head.subarray(0, 4).toString() !== "MVB1") throw new Error("not an encrypted backup file");
  const d = crypto.createDecipheriv("aes-256-gcm", key, head.subarray(4, 16)); d.setAuthTag(tag);
  try { await pipeline(fs.createReadStream(src, { start: 16, end: st.size - 17 }), d, fs.createWriteStream(dst, { mode: 0o600 })); }
  catch (e) { try { fs.unlinkSync(dst); } catch (x) { /* ignore */ } throw new Error("decryption failed: wrong key or the file was modified"); }
}

async function tableCounts(client) {
  const t = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1"); const out = {};
  for (const r of t.rows) out[r.tablename] = (await client.query(`SELECT count(*)::bigint AS n FROM public."${r.tablename.replace(/"/g, '""')}"`)).rows[0].n * 1;
  return out;
}
async function inspectDb(url) {
  const c = new Client({ connectionString: url }); await c.connect();
  try {
    const mig = await c.query("SELECT max(version) AS v FROM schema_migrations").then((r) => r.rows[0].v).catch(() => null);
    const admins = await c.query("SELECT count(*)::int AS n FROM admin_users").then((r) => r.rows[0].n).catch(() => null);
    return { migration: mig, admins, counts: await tableCounts(c) };
  } finally { await c.end(); }
}

async function backup({ url, dir, encryptKey = null, now = new Date(), log = () => {} }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  const raw = path.join(dir, `mv-${stamp}.dump`); const started = Date.now();
  const info = await inspectDb(url);
  await run(findBin("pg_dump"), ["--format=custom", "--no-owner", "--no-privileges", "--file", raw], pgEnv(url));
  let file = raw;
  const plainSha = await sha256File(raw);
  if (encryptKey) { file = raw + ".enc"; await encryptFile(raw, file, encryptKey); fs.unlinkSync(raw); }
  fs.chmodSync(file, 0o600);
  const manifest = { format: 1, createdAt: now.toISOString(), file: path.basename(file), encrypted: !!encryptKey, sha256: await sha256File(file), plainSha256: plainSha, sizeBytes: fs.statSync(file).size,
    schemaVersion: info.migration, administrators: info.admins, tableRows: info.counts, durationMs: Date.now() - started, tool: (await run(findBin("pg_dump"), ["--version"], process.env)).out.trim() };
  fs.writeFileSync(file + ".manifest.json", JSON.stringify(manifest, null, 2), { mode: 0o600 });
  log(`wrote ${file} (${manifest.sizeBytes} bytes)`);
  return { file, manifest };
}

/** Restore into an explicit EMPTY database. `liveUrl` (if given) is refused as a target. */
async function restore({ file, targetUrl, liveUrl = null, decryptKey = null, log = () => {} }) {
  const mpath = file + ".manifest.json"; if (!fs.existsSync(file) || !fs.existsSync(mpath)) throw new Error("backup file or its manifest is missing");
  const m = JSON.parse(fs.readFileSync(mpath, "utf8"));
  const norm = (u) => { const x = new URL(u); return `${x.hostname}:${x.port || 5432}${x.pathname}`; };
  if (liveUrl && norm(liveUrl) === norm(targetUrl)) throw new Error("refusing to restore over the live database: pick a different, empty target");
  if ((await sha256File(file)) !== m.sha256) throw new Error("checksum mismatch: the backup file is corrupt or was modified; nothing was restored");
  const t = new Client({ connectionString: targetUrl }); await t.connect();
  try { const n = (await t.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'")).rows[0].n; if (n > 0) throw new Error("the target database is not empty; restore into a new empty database"); } finally { await t.end(); }
  let src = file, tmp = null;
  if (m.encrypted) {
    if (!decryptKey) throw new Error("this backup is encrypted: provide the key (SECRETS_ENCRYPTION_KEY of the original installation)");
    tmp = path.join(os.tmpdir(), `mv-restore-${crypto.randomBytes(6).toString("hex")}.dump`); await decryptFile(file, tmp, decryptKey); src = tmp;
    if ((await sha256File(src)) !== m.plainSha256) { fs.unlinkSync(tmp); throw new Error("decrypted content does not match the manifest"); }
  }
  try { await run(findBin("pg_restore"), ["--exit-on-error", "--no-owner", "--no-privileges", "--dbname", new URL(targetUrl).pathname.slice(1), src], pgEnv(targetUrl)); }
  finally { if (tmp) try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ } }
  const after = await inspectDb(targetUrl); const problems = [];
  if (after.migration !== m.schemaVersion) problems.push(`schema version ${after.migration} != ${m.schemaVersion}`);
  if (after.admins !== m.administrators) problems.push(`administrators ${after.admins} != ${m.administrators}`);
  for (const [tbl, n] of Object.entries(m.tableRows)) if (after.counts[tbl] !== n) problems.push(`${tbl}: ${after.counts[tbl]} rows, expected ${n}`);
  log(problems.length ? "verification FAILED" : "verification passed");
  return { ok: problems.length === 0, problems, restored: after };
}

/** The recovery drill: restore into a temporary database (created from `adminUrl`), verify, drop. */
async function verifyRestore({ file, adminUrl, decryptKey = null, log = () => {} }) {
  const name = "mv_restore_check_" + crypto.randomBytes(4).toString("hex"); const a = new Client({ connectionString: adminUrl }); await a.connect();
  const u = new URL(adminUrl); u.pathname = "/" + name; const target = u.toString();
  try { await a.query(`CREATE DATABASE ${name} TEMPLATE template0`); return await restore({ file, targetUrl: target, decryptKey, log }); }
  finally { try { await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } catch (e) { /* ignore */ } await a.end(); }
}

/** Record the outcome so the dashboard can show "last backup" and warn when it is stale. */
async function logRun(db, kind, { ok, file, manifest, note }) {
  await db.query("INSERT INTO backup_log (kind, finished_at, ok, file_name, size_bytes, sha256, note) VALUES ($1, now(), $2, $3, $4, $5, $6)", [kind, !!ok, file ? path.basename(file) : null, manifest ? manifest.sizeBytes : null, manifest ? manifest.sha256 : null, note ? String(note).slice(0, 300) : null]);
}

module.exports = { backup, restore, verifyRestore, logRun, backupKey, pgEnv, findBin, inspectDb };
