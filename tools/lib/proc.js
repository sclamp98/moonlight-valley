"use strict";
/* Run a helper program synchronously WITHOUT pipes.

   Why this exists (the root cause of the Windows hang): `spawnSync(cmd, args, { encoding: "utf8" })` captures stdout/stderr through
   pipes and does not return until every copy of the pipe's write end is closed. `pg_ctl start` launches the long-lived PostgreSQL
   server as a child; on Windows that server inherits the pipe handles, so the pipe never reaches EOF and spawnSync blocks for as long
   as the server lives (i.e. forever, until Ctrl+C), even though pg_ctl itself has long since exited and the server is healthy.
   Redirecting the child's output to FILES instead means there is no pipe to wait on, so the call returns when the program exits.
   A hard timeout is applied to every call so a misbehaving tool becomes an error, never a hang. */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

let seq = 0;
/** @returns {{status:number|null, signal:string|null, timedOut:boolean, error:Error|undefined, stdout:string, stderr:string}} */
function runTool(cmd, args, { timeoutMs = 120000, env, cwd, captureDir } = {}) {
  const own = !captureDir, dir = captureDir || fs.mkdtempSync(path.join(os.tmpdir(), "mv-run-"));
  const tag = `run-${process.pid}-${Date.now().toString(36)}-${seq++}`, outF = path.join(dir, tag + ".out"), errF = path.join(dir, tag + ".err");
  const out = fs.openSync(outF, "w"), err = fs.openSync(errF, "w"); let r;
  try { r = spawnSync(cmd, args, { stdio: ["ignore", out, err], timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true, env, cwd }); }
  finally { fs.closeSync(out); fs.closeSync(err); }
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch (e) { return ""; } };
  const res = { status: r.status, signal: r.signal, timedOut: !!(r.error && r.error.code === "ETIMEDOUT"), error: r.error, stdout: read(outF), stderr: read(errF) };
  // A server started by the tool may still hold these two files open (Windows refuses to delete open files), so cleanup is best-effort;
  // when captureDir is supplied the files simply live and die with that directory.
  if (own) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { /* left in the OS temp dir */ } }
  return res;
}
const describe = (r) => (r.timedOut ? "timed out" : r.error ? String(r.error.message) : `exit ${r.status}${r.signal ? " signal " + r.signal : ""}`) + (r.stderr.trim() || r.stdout.trim() ? ": " + (r.stderr.trim() || r.stdout.trim()).split("\n").slice(-6).join(" | ") : "");

module.exports = { runTool, describe };
