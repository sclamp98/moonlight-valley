# Moonlight Arena v1 system: start here

This package adds a complete management backend, admin dashboard and Premium access system **next to** the existing game. The game, Cinema, Drive player, HEVC playback, multiplayer/Ably relay, old library and in-game admin are untouched, except one feature-flagged line (see `docs/CHANGED-FILES-REPORT.md`). Everything new is **off by default**.

| What | Where |
|---|---|
| Admin dashboard (10 sections) | `admin-dashboard/` → open `/admin-dashboard/` |
| Player Premium page | `premium/` → `/premium/` |
| API (`/api/v1`), services, jobs, backup | `server/`, `api/v1.js` |
| Migrations 0001–0006 | `server/db/migrations/` |
| Game bridge (dormant) | `cinema/library_v1.js` |
| Tests | `tools/test_v1_*.js` (results: `docs/TEST-RESULTS.md`) |

Read in this order: `docs/INSTALL-LOCAL.md` (run it), `docs/DEPLOYMENT.md`, `docs/ENV.md`, `docs/SECURITY-REVIEW.md`, `docs/BACKUP-RESTORE.md`, `docs/KNOWN-ISSUES.md`, `docs/REAL-SERVICE-CHECKLIST.md`, `docs/CHANGED-FILES-REPORT.md`, `docs/TEST-RESULTS.md`, `docs/ARCHITECTURE.md`, `docs/LAUNCH-READINESS-GOOGLE-DRIVE.md`.

## Dashboard sections
Overview · Movie Library · Premium Access · Provider Management · Session Pool · Waiting Queue · Analytics · Advertising Settings · Users and Activity · Security and System Settings. All are live against the API (no placeholders).

## Switches (all default OFF)
`flags.premium_enabled`, `ads.test_provider_enabled`, `flags.library_backend` (`legacy`|`v1`) in the dashboard; `CINEMA_CONFIG.v1Library` in `cinema/config.js`. Nothing was pushed, deployed, or changed at DNS/production.

## Packaging note
To keep the ZIP small, ~400 **unchanged** binary files from the original repository (game art, ROMs, audio, screenshots) are omitted; they are listed in `docs/OMITTED-UNCHANGED-FILES.txt`. Unzip this package **over a copy of your existing repository** (all omitted files are identical to GitHub `main`) and you have the complete project.
