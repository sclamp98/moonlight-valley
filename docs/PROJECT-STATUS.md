# Project status and history (read this first if documents disagree)

## What this package is
The **complete** Moonlight Arena v1 system as one integrated project, delivered in a single ZIP, as you instructed in the "COMPLETE SYSTEM BUILD (ALL PHASES)" message.

## How it got here
1. **Phase 0 (foundation)** was proposed, approved by you, built and delivered as its own ZIP with `docs/PHASE-0-REPORT.md`, which then said "Phase 1 awaiting approval".
2. **You then changed the strategy**: no per-phase ZIPs or approvals; build everything, test each module, integrate, deliver once. Everything after Phase 0 was built under that instruction. Nothing beyond Phase 0 was built *before* you gave it.
3. `PHASE-0-REPORT.md` was **not updated** when the scope changed. That was my omission, not a statement of current fact. It now carries a "historical" banner. Where it disagrees with this file, `README`, `TEST-RESULTS.md` or `CHANGED-FILES-REPORT.md`, those win.

## Phases / modules included (all in this ZIP)
| Internal phase | Contents | Tests |
|---|---|---|
| 0 Foundation | portable Node backend, Vercel + Node adapters, migration 0001, single admin, sessions, settings, audit, rate limiting | test_v1_db, test_v1_security, test_v1_adapters |
| 1 Movie library | migration 0003, genres/movies/subtitles, optimistic locking, presigned R2 uploads, public catalog | test_v1_library |
| 2 Providers + premium | migration 0004, providers, authorizations, slots, offerings, reservations/queue/entitlements engine | test_v1_premium |
| 3 Users | migration 0002, accounts, Google ID-token sign-in, verification/reset, outbox mail | test_v1_users |
| 4 Ads | migration 0005, ad providers, signed (HMAC) reward callbacks, QA test provider | test_v1_premium |
| 5 Analytics / ops | migration 0006, events, rollups, maintenance, job log, backup/restore/DR drill, least-privilege role tool | test_v1_ops |
| 6 Dashboard | `admin-dashboard/`, ten sections | test_v1_dashboard (Chromium) |
| 7 Player page | `premium/` | test_v1_player_page (Chromium) |
| 8 Game bridge | `cinema/library_v1.js` + one guarded line, **dormant** | test_v1_game_bridge |
| Cross-cutting | API security review and fuzz | test_v1_apisec |

## Switches: all OFF as shipped
`flags.premium_enabled=false`, `flags.library_backend=legacy`, `ads.test_provider_enabled=false`, `CINEMA_CONFIG.v1Library` absent. The game runs on its original code path. No production system, GitHub, Vercel or DNS setting was touched.
