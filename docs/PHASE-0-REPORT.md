> **HISTORICAL DOCUMENT: SUPERSEDED.** This is the report delivered with the Phase 0 foundation ZIP and is kept unedited below for the record. Its statements ("foundation only", "no dashboard", "46 tests", "Phase 1 awaiting approval", "3 modified files") described that earlier delivery and are **no longer true of this package**. After Phase 0 you replaced the phase-by-phase process with a single complete build. For the current state read `docs/PROJECT-STATUS.md`, `docs/TEST-RESULTS.md` and `docs/CHANGED-FILES-REPORT.md`.

# Phase 0 report — foundation

Status: **complete, awaiting your review. Nothing deployed; no DNS, hosting or production setting touched. Phase 1 not started.**

## What Phase 0 adds
A portable Node backend under `server/` (exposed on Vercel as one function, `api/v1.js`, and on any Node host via `server/adapters/node.js`), PostgreSQL migrations, a single-admin installer, hardened admin sessions, a settings registry holding the approved premium defaults (3 ads / 60 min / 5 sessions / queue on; every timing editable through `PUT /api/v1/admin/settings`), an append-only audit log, DB-backed rate limits and a maintenance job. No dashboard UI yet (Phase 2).

**Node:** pinned to **24.x** (LTS; `.nvmrc` = 24, `engines.node` = `24.x`). Tests pass on Node 22.23 and 24.24.

## Files
**New (43):** `package.json`, `package-lock.json`, `.nvmrc`, `Dockerfile`, `.dockerignore`, `api/v1.js`, everything under `server/` (adapters, app, auth, db + `migrations/0001_foundation.sql`, http, routes, services, scripts), `docs/*` (this file, ENV, DEPLOYMENT, ARCHITECTURE, REAL-SERVICE-CHECKLIST, LAUNCH-READINESS-GOOGLE-DRIVE stub), `tools/test_v1_*.js`, `tools/lib/*`, `tools/v1_check_scope.js`.
**Modified (3, additive only):** `vercel.json` (adds `rewrites` for `/api/v1/*` and `redirects` hiding `server/`, `package*.json`, `Dockerfile`, `docs/`; headers/functions untouched; no crons), `.env.example` (new variable names), `SECURITY.md` (fixed the stale "no database/admin panel" claim; added v1 section).
**Game, Cinema, Drive player, multiplayer, old library, in-game admin, legacy `api/*.js`: byte-identical** (`node tools/v1_check_scope.js <pristine copy>`).

## Environment variables, migrations
See `docs/ENV.md` and `docs/DEPLOYMENT.md`. Required: `DATABASE_URL`, `SECRETS_ENCRYPTION_KEY`; for cron `CRON_SECRET`. Steps: `npm run v1:migrate` → `npm run v1:install-admin` → `npm run v1:verify-install`.

## Test results
**Baseline (unmodified repo), 33 existing suites, real Chromium:** 21 clean; pre-existing failures (identical before and after my changes): `test_arcade.py` (2), `test_hall.py` (1), `test_mobile.py` (1), `test_cinema.py` (2, seek-bar drag), and `test_breakables/clothing/farming/library/social/tictactoe/weapons.py` exit non-zero (sandbox: Ably/emulator CDN hosts blocked, so not investigated further).
**After Phase 0:** same per-suite results on all 33. Two suites differed on the first run (`test_ui_modern.py`, `test_cinema.py`) and matched on rerun (flaky timing; test_cinema 195 pass/2 fail on both trees).
**New v1 tests — real local PostgreSQL 16 (NOT Neon), real HTTP; 46/46 pass** (Node 22 and Node 24): DB constraints, migrations, one-admin guarantees, concurrency (6 parallel installers → 1 admin; 60 parallel rate-limit hits counted exactly; serialization retries), login/lockout/rate limit/CSRF/origin/CORS, every admin route 401 unauthenticated, session expiry/revocation, fail-closed 503, leak-free errors, settings validation and audit, redaction, cron auth, static allowlist, legacy mount, config.
**Simulated, not real:** Vercel runtime (a Vercel-style request object only), Neon pooler behaviour. **Not run at all:** Docker build (no daemon), anything against R2/Ably/Google/Neon.
Two bugs the new tests found and I fixed: audit redaction hid settings key names; an un-migrated DB gave 500 instead of 503.

## Needs verification on a Vercel Preview (not production)
1. The `/api/v1/*` rewrite preserving the original URL for `api/v1.js`.
2. The redirects actually hide `/server/*` and `package*.json` (on the Node host this is tested and works).
3. Adding `package.json` triggers `npm install` and `engines` 24.x switches **all** functions' runtime at the next deploy.
4. `@node-rs/argon2` native binary loads (scrypt fallback exists).

## Known limitations / your decisions
* Use a non-superuser DB role without TRUNCATE/DELETE on guarded tables (`verify-install` warns).
* Vercel Hobby is personal/non-commercial and cron is once daily; no cron configured.
* Real-service checks are listed in `docs/REAL-SERVICE-CHECKLIST.md`.

Next: Phase 1 (Movie Library backend and presigned R2 assets) — **waiting for your approval.**
