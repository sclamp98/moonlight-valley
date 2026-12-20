"use strict";
/* Test harness: a REAL PostgreSQL server (not an emulator) for the v1 tests.

   * If TEST_DATABASE_URL is set, tests use that server (each test file creates its own throw-away database, dropped again at stop()).
   * Otherwise a temporary cluster is created from locally installed PostgreSQL binaries: PG_BIN, or the newest version found under
     /usr/lib/postgresql (Linux) or C:\Program Files\PostgreSQL (Windows). The cluster lives in a fresh temp directory, listens on
     127.0.0.1 only, never touches any existing PostgreSQL service or data directory, and is always stopped and deleted:
     by stop(), and as a safety net on process exit, Ctrl+C (SIGINT) or SIGTERM.
   When run as root on Linux the cluster runs as the OS user "postgres" (PostgreSQL refuses root).
   Every external call has a timeout and a failure carries the step trace plus the tail of the server log. Set MV_TEST_DEBUG=1 to
   print each step with timings as it happens.
   This is a real PostgreSQL engine with true multi-connection concurrency, but a LOCAL server, not Neon. */
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { Client } = require("pg");
const { runTool, describe } = require("./proc");

const IS_WIN = process.platform === "win32";
const DEBUG = /^(1|true|yes)$/i.test(process.env.MV_TEST_DEBUG || "");
const exe = (n) => (IS_WIN ? n + ".exe" : n);
const T = { initdb: 120000, start: 90000, stop: 40000, connect: 10000, query: 60000, ready: 30000 };

function findBin() {
  let dir = process.env.PG_BIN;
  if (!dir) {
    const bases = IS_WIN ? [process.env.ProgramFiles && path.join(process.env.ProgramFiles, "PostgreSQL")].filter(Boolean) : ["/usr/lib/postgresql"];
    for (const base of bases) {
      if (!fs.existsSync(base)) continue;
      const v = fs.readdirSync(base).filter((x) => /^\d+$/.test(x)).sort((a, b) => +b - +a)[0];
      if (v) { dir = path.join(base, v, "bin"); break; }
    }
    if (!dir) throw new Error("No PostgreSQL binaries found. Install PostgreSQL and set PG_BIN to its bin directory, or set TEST_DATABASE_URL.");
  }
  if (!fs.existsSync(path.join(dir, exe("initdb"))) || !fs.existsSync(path.join(dir, exe("pg_ctl")))) throw new Error(`PG_BIN "${dir}" does not contain ${exe("initdb")} and ${exe("pg_ctl")}. Point PG_BIN at PostgreSQL's bin directory.`);
  return dir;
}
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on("error", rej); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const portOpen = (port) => new Promise((res) => { const s = net.connect({ port, host: "127.0.0.1" }); const done = (v) => { s.destroy(); res(v); }; s.setTimeout(2000, () => done(false)); s.on("connect", () => done(true)); s.on("error", () => done(false)); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (file, n = 15) => { try { return fs.readFileSync(file, "utf8").trim().split("\n").slice(-n).join("\n"); } catch (e) { return "(no server log)"; } };

/** One short-lived client with connect and query timeouts, always closed. */
async function withClient(url, fn) {
  const c = new Client({ connectionString: url, connectionTimeoutMillis: T.connect, query_timeout: T.query, statement_timeout: T.query });
  c.on("error", () => {}); await c.connect();
  try { return await fn(c); } finally { try { await c.end(); } catch (e) { /* already closed */ } }
}

async function startPostgres() {
  const t0 = Date.now(), trace = [];
  const step = (m) => { const line = `[pg-harness +${Date.now() - t0}ms] ${m}`; trace.push(line); if (DEBUG) console.error(line); };
  const created = []; let adminUrl, cluster = null, stopped = false;

  if (process.env.TEST_DATABASE_URL) {
    adminUrl = process.env.TEST_DATABASE_URL; step("using TEST_DATABASE_URL (external server; databases created here are dropped at stop())");
  } else {
    const bin = findBin(), root = !IS_WIN && typeof process.getuid === "function" && process.getuid() === 0;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mv-pgtest-")), data = path.join(dir, "data"), logFile = path.join(dir, "log"), port = await freePort();
    if (!IS_WIN) fs.chmodSync(dir, 0o755);
    if (root) runTool("chown", ["-R", "postgres", dir], { timeoutMs: 30000 });
    const run = (cmd, args, o = {}) => { const full = path.join(bin, exe(cmd)); return root ? runTool("runuser", ["-u", "postgres", "--", full, ...args], o) : runTool(full, args, o); };
    cluster = { dir, data, port, started: false };
    step(`temp cluster dir ${dir}; PostgreSQL bin ${bin}; port ${port}`);
    // Last-resort cleanup so no server or temp dir survives a crash, an open handle, Ctrl+C or SIGTERM.
    const emergency = () => { if (stopped) return; try { run("pg_ctl", ["-D", data, "-m", "immediate", "-t", "20", "stop"], { timeoutMs: 30000, captureDir: dir }); } catch (e) { /* best effort */ } try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { /* best effort */ } };
    const onSig = (sig) => () => { emergency(); process.kill(process.pid, sig); };
    const sigint = onSig("SIGINT"), sigterm = onSig("SIGTERM");
    process.once("exit", emergency); process.once("SIGINT", sigint); process.once("SIGTERM", sigterm);
    cluster.detach = () => { process.removeListener("exit", emergency); process.removeListener("SIGINT", sigint); process.removeListener("SIGTERM", sigterm); };
    cluster.emergency = emergency;

    const fail = (what, r) => { const msg = `${what}: ${r ? describe(r) : ""}\n--- harness trace ---\n${trace.join("\n")}\n--- server log (tail) ---\n${tail(logFile)}`; try { emergency(); } catch (e) { /* ignore */ } cluster.detach(); throw new Error(msg); };

    step("initdb ...");
    let r = run("initdb", ["-D", data, "-A", "trust", "-U", "mvtest", "--no-sync", "-E", "UTF8"], { timeoutMs: T.initdb, captureDir: dir });
    if (r.status !== 0) fail("initdb failed", r);
    step("initdb done");

    // On Windows there are no unix-domain socket dirs, so -k is POSIX-only. -t bounds pg_ctl's own wait for readiness.
    const opts = [`-p ${port}`, ...(IS_WIN ? [] : [`-k ${dir}`]), "-c listen_addresses=127.0.0.1", "-c fsync=off", "-c synchronous_commit=off", "-c max_connections=300"].join(" ");
    step("pg_ctl start ...");
    r = run("pg_ctl", ["-D", data, "-o", opts, "-l", logFile, "-w", "-t", "60", "start"], { timeoutMs: T.start, captureDir: dir });
    if (r.status !== 0) fail(r.timedOut ? `pg_ctl start did not return within ${T.start / 1000}s` : "pg_ctl start failed", r);
    cluster.started = true; step("pg_ctl start returned (server launched)");

    adminUrl = `postgres://mvtest@127.0.0.1:${port}/postgres`;
    // Independent readiness proof: do not trust pg_ctl alone; actually run a query.
    const deadline = Date.now() + T.ready; let last = "";
    for (;;) {
      try { await withClient(adminUrl, (c) => c.query("SELECT 1")); break; } catch (e) { last = e.message; }
      if (Date.now() > deadline) fail(`server did not accept connections within ${T.ready / 1000}s (last error: ${last})`);
      await sleep(250);
    }
    step("server accepts queries");
  }

  let n = 0;
  async function createDatabase(prefix = "t") {
    const name = `${String(prefix).toLowerCase().replace(/[^a-z0-9_]/g, "_")}_${process.pid}_${Date.now().toString(36)}_${n++}`;
    step(`CREATE DATABASE ${name}`);
    await withClient(adminUrl, (c) => c.query(`CREATE DATABASE "${name}" TEMPLATE template0`));
    created.push(name); const u = new URL(adminUrl); u.pathname = "/" + name; return u.toString();
  }

  /** Idempotent. Returns what actually happened so callers/tests can verify cleanup. */
  async function stop() {
    if (stopped) return { alreadyStopped: true };
    stopped = true; const out = { serverStopped: null, dirRemoved: null, droppedDatabases: 0 };
    if (!cluster) {                                              // external server: only remove what we created
      for (const name of created) { try { await withClient(adminUrl, (c) => c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)); out.droppedDatabases++; } catch (e) { step(`could not drop ${name}: ${e.message}`); } }
      return out;
    }
    const bin = findBin(), root = !IS_WIN && typeof process.getuid === "function" && process.getuid() === 0;
    const full = path.join(bin, exe("pg_ctl")), args = ["-D", cluster.data, "-m", "immediate", "-w", "-t", "30", "stop"];
    step("pg_ctl stop ...");
    const r = root ? runTool("runuser", ["-u", "postgres", "--", full, ...args], { timeoutMs: T.stop }) : runTool(full, args, { timeoutMs: T.stop });
    for (let i = 0; i < 20 && (await portOpen(cluster.port)); i++) await sleep(250);
    out.serverStopped = !(await portOpen(cluster.port)); if (!out.serverStopped) step(`server still answering after stop (${describe(r)})`);
    for (let i = 0; i < 10; i++) { try { fs.rmSync(cluster.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { /* Windows may keep files open briefly */ } if (!fs.existsSync(cluster.dir)) break; await sleep(300); }
    out.dirRemoved = !fs.existsSync(cluster.dir);
    cluster.detach(); step(`stopped: server ${out.serverStopped ? "down" : "STILL UP"}, dir ${out.dirRemoved ? "removed" : "NOT removed"}`);
    return out;
  }
  return { adminUrl, createDatabase, stop, trace, clusterDir: cluster && cluster.dir, port: cluster && cluster.port };
}

module.exports = { startPostgres, withClient };
