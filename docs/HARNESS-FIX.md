# Fix: PostgreSQL test harness hang on Windows

## What caused it
`tools/lib/pg-harness.js` ran `initdb` and `pg_ctl` with `spawnSync(..., { encoding: "utf8" })`, which captures output through **pipes** and returns only when every copy of the pipe's write end is closed.
`pg_ctl start` launches the long-lived PostgreSQL server as a child. On Windows that server inherits the pipe handles, so the pipe never closes while the server runs. `spawnSync` therefore blocked **after** PostgreSQL was already healthy and listening, until you pressed Ctrl+C. That is exactly what you saw (log says "ready to accept connections", nothing else happens, and no test output because Node's reporter prints only after a file finishes).

It was **not** `CREATE DATABASE`, the `pg` client, migrations, password hashing, the HTTP server or the test runner: the harness never got that far. (On Linux `pg_ctl` closes those handles itself, which is why it never showed there.)

## Honest scope of verification
I could not run Windows here. The mechanism is demonstrated on Linux by `tools/test_v1_harness.js` (a launcher that exits at once but leaves a child holding stdio: `spawnSync` with pipes took ~4065 ms, the new runner ~30 ms). The conclusion that this is **your** hang rests on that mechanism plus your observations. **Please run the Windows commands below; they will confirm or refute it**, and `MV_TEST_DEBUG=1` shows exactly which step is running if anything still stalls.

## Changes
| File | Change |
|---|---|
| `tools/lib/proc.js` (new) | `runTool()`: runs a program synchronously with stdout/stderr redirected to **files**, not pipes, plus a hard timeout (kills the tool, reports `timedOut`). |
| `tools/lib/pg-harness.js` (rewritten) | Uses `runTool` for `initdb`/`pg_ctl`; timeouts on every step (initdb 120 s, start 90 s, stop 40 s, connect 10 s, query 60 s, readiness 30 s); proves readiness by really running `SELECT 1` instead of trusting `pg_ctl`; Windows support (`.exe`, no `-k` socket dir, no chown/chmod, finds `C:\\Program Files\\PostgreSQL\\<n>\\bin`); validates `PG_BIN` with a clear message; sanitised, quoted database names; every client has connect/query timeouts and is always closed; `stop()` is idempotent, verifies the port is closed and the directory removed (retries for Windows file locks) and returns what happened; **safety net**: the cluster is stopped and deleted on process exit, Ctrl+C and SIGTERM; with `TEST_DATABASE_URL` only the databases the harness created are dropped; failures include a step trace and the tail of the server log; `MV_TEST_DEBUG=1` prints each step with timings. Same exports plus `withClient`; `startPostgres()` API unchanged. |
| `server/ops/backup.js` | `findBin` now looks for `pg_dump.exe`/`pg_restore.exe` on Windows. Before, `PG_BIN` was silently ignored on Windows and the backup tests would fail with "could not start" (a failure, not a hang). No behaviour change on Linux. |
| `tools/test_v1_harness.js` (new) | 7 tests: the root-cause diagnostic; runner returns while a child still holds stdio; output/exit-code capture and timeout kill; bad `PG_BIN` fails fast; full lifecycle with proof the server is down and directory gone; cleanup when a process exits without `stop()`; cleanup on Ctrl+C (SIGINT, POSIX only). |
| `package.json` | `v1:test` adds `--test-timeout=300000` so any single stuck test or hook becomes a failure after 5 minutes instead of a hang. |
| `docs/HARNESS-FIX.md` (new) | this file. |

No game, dashboard, security control, database permission or production setting was changed. Nothing connects to your PostgreSQL service: the harness only ever uses its own temp cluster on a random localhost port.

## Verify on Windows (PowerShell, from `F:\moonlight-valley`)
```
$env:PG_BIN = "F:\Work MoonligthArena DB\bin"
$env:MV_TEST_DEBUG = "1"
node --test --test-concurrency=1 --test-reporter=spec tools/test_v1_harness.js
node --test --test-concurrency=1 --test-reporter=spec tools/test_v1_adapters.js
npm run v1:test
Get-Process postgres -ErrorAction SilentlyContinue        # afterwards: only your own service's processes
Get-ChildItem $env:TEMP -Directory -Filter mv-pgtest-*      # afterwards: none
```
Expect in debug output: `pg_ctl start returned (server launched)` followed within a second or two by `server accepts queries`.

## Other things that can fail (not hang) on Windows
* The two browser suites need Playwright, which is not in `package.json`: `npm i --no-save playwright` then `npx playwright install chromium`.
* `tools/lib/mock-r2.js` makes a throw-away TLS certificate with `openssl`; install Git for Windows or add `openssl.exe` (for example `C:\\Program Files\\Git\\usr\\bin`) to `PATH`.
* Test names that rely on POSIX behaviour (the SIGINT cleanup test) are skipped on Windows.

## Results (Linux sandbox, Node 22, real PostgreSQL 16)
* `tools/test_v1_adapters.js` alone, spec reporter: 8 tests, 8 pass, 0 fail, 0 skipped, 0 cancelled.
* `npm run v1:test`: **105 tests, 105 pass, 0 fail, 0 skipped, 0 cancelled** (98 existing + 7 new). The 98 existing suites needed no change.
* After the runs: no `postgres` process and no `mv-pgtest-*` directory left. (One stale directory from an earlier run of the *old* harness was present at the start, which is the leak this fixes.)
* Not run: Windows itself, PostgreSQL 19.
