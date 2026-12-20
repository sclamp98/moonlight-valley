"use strict";
/* Tests for the test harness itself: the Windows hang (pipe inherited by the long-lived server), timeouts, and guaranteed cleanup.
   Uses only Node + the real PostgreSQL binaries. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), net = require("net");
const { spawn, spawnSync } = require("child_process");
const { runTool } = require("./lib/proc");
const { startPostgres, withClient } = require("./lib/pg-harness");

const EXTERNAL = !!process.env.TEST_DATABASE_URL;
const NODE = process.execPath;
// A tool that behaves like `pg_ctl start`: it launches a long-lived child that INHERITS its stdio, then exits immediately.
const LINGER_MS = 4000;
const LAUNCHER = `require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, ${LINGER_MS})"], { stdio: "inherit", detached: true, windowsHide: true }).unref();`;
const portOpen = (port) => new Promise((res) => { const s = net.connect({ port, host: "127.0.0.1" }); const done = (v) => { s.destroy(); res(v); }; s.setTimeout(1500, () => done(false)); s.on("connect", () => done(true)); s.on("error", () => done(false)); });
const waitGone = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };

test("ROOT CAUSE (diagnostic): does spawnSync with piped output block while a launched child lives?", (t) => {
  const t0 = Date.now(); const r = spawnSync(NODE, ["-e", LAUNCHER], { encoding: "utf8" }); const ms = Date.now() - t0;
  assert.equal(r.status, 0);
  // Informational, not asserted (platform behaviour): the launcher exits at once, but the pipe stays open while its child lives. That is
  // what froze `pg_ctl start`. The assertion that matters is the next test.
  t.diagnostic(`spawnSync(pipes) took ${ms} ms for a launcher that exits immediately; its child lives ${LINGER_MS} ms`);
});

test("FIX: runTool returns as soon as the launcher exits, even though its child keeps running", () => {
  const t = Date.now(); const r = runTool(NODE, ["-e", LAUNCHER], { timeoutMs: 20000 });
  const ms = Date.now() - t;
  assert.equal(r.status, 0); assert.ok(ms < LINGER_MS - 1500, `returned in ${ms} ms, before the lingering child ended`);
});

test("runTool: captures stdout, stderr and exit code; a hung tool is killed at the timeout and reported", () => {
  const r = runTool(NODE, ["-e", "console.log('out-text'); console.error('err-text'); process.exit(3)"]);
  assert.equal(r.status, 3); assert.match(r.stdout, /out-text/); assert.match(r.stderr, /err-text/); assert.equal(r.timedOut, false);
  const t = Date.now(); const h = runTool(NODE, ["-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 1000 });
  assert.equal(h.timedOut, true); assert.ok(Date.now() - t < 10000, "the timeout fired");
});

test("a missing/incorrect PG_BIN is a fast, explicit error, not a hang", { skip: EXTERNAL }, async () => {
  const saved = process.env.PG_BIN; process.env.PG_BIN = __dirname;
  try { const t = Date.now(); await assert.rejects(startPostgres(), /PG_BIN .* does not contain/); assert.ok(Date.now() - t < 5000); }
  finally { if (saved === undefined) delete process.env.PG_BIN; else process.env.PG_BIN = saved; }
});

test("lifecycle: start, create database, query, stop; server is down and the temp directory is gone", { skip: EXTERNAL }, async () => {
  const pg = await startPostgres();
  try {
    const url = await pg.createDatabase("harness test!");
    assert.match(new URL(url).pathname, /^\/harness_test__\d+_/, "database names are sanitised");
    assert.equal((await withClient(url, (c) => c.query("SELECT 41 + 1 AS n"))).rows[0].n, 42);
    assert.equal(await portOpen(pg.port), true); assert.ok(fs.existsSync(pg.clusterDir));
  } finally {
    const res = await pg.stop();
    assert.equal(res.serverStopped, true); assert.equal(res.dirRemoved, true);
    assert.equal(await portOpen(pg.port), false, "nothing is listening any more"); assert.equal(fs.existsSync(pg.clusterDir), false);
    assert.deepEqual(await pg.stop(), { alreadyStopped: true }, "stop() is idempotent");
  }
});

const CHILD = `const { startPostgres } = require(${JSON.stringify(require.resolve("./lib/pg-harness"))}); (async () => { const pg = await startPostgres(); await pg.createDatabase("x"); console.log("READY " + JSON.stringify({ dir: pg.clusterDir, port: pg.port })); MODE })();`;

test("safety net: a test process that exits WITHOUT calling stop() still leaves no server or directory behind", { skip: EXTERNAL }, async () => {
  const r = runTool(NODE, ["-e", CHILD.replace("MODE", "process.exit(0)")], { timeoutMs: 120000 });
  const m = /READY (\{.*\})/.exec(r.stdout); assert.ok(m, "child started a cluster: " + r.stdout + r.stderr); const { dir, port } = JSON.parse(m[1]);
  assert.ok(await waitGone(async () => !(await portOpen(port))), "server was shut down by the exit hook");
  assert.ok(await waitGone(async () => !fs.existsSync(dir)), "temp directory was removed by the exit hook");
});

test("safety net: Ctrl+C (SIGINT) during a run shuts the temporary server down and removes its directory", { skip: EXTERNAL || process.platform === "win32" }, async () => {
  const child = spawn(NODE, ["-e", CHILD.replace("MODE", "setInterval(() => {}, 1000)")], { stdio: ["ignore", "pipe", "pipe"] });
  let out = ""; child.stdout.on("data", (d) => { out += d; });
  const info = await new Promise((res, rej) => { const to = setTimeout(() => rej(new Error("child never became ready: " + out)), 120000); child.stdout.on("data", () => { const m = /READY (\{.*\})/.exec(out); if (m) { clearTimeout(to); res(JSON.parse(m[1])); } }); child.on("exit", () => rej(new Error("child exited early: " + out))); });
  const exited = new Promise((r) => child.on("exit", (code, sig) => r(sig || code)));
  child.kill("SIGINT"); const how = await exited;
  assert.equal(how, "SIGINT", "the process still terminates by the signal (default behaviour preserved)");
  assert.ok(await waitGone(async () => !(await portOpen(info.port))), "server stopped"); assert.ok(await waitGone(async () => !fs.existsSync(info.dir)), "directory removed");
});
