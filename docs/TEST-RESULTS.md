# Test results

Every number below comes from a run executed in this build environment. "Real" = real software; "Simulated" = a stand-in I wrote; "Not run" = could not be executed here. Run `npm run v1:test` to reproduce the v1 numbers.

## A. New system (tools/test_v1_*.js): 98 tests, 98 passed, 0 failed
Run twice: **Node 22.23.5** (98/98) and **Node 24.24.0** (98/98, 55 s). Each file boots its own **real PostgreSQL 16** and runs the app as the least-privilege role.

| Suite | Tests | What it proves | Real / simulated |
|---|---|---|---|
| test_v1_db.js | 18 | Migrations on a clean DB, repeated, concurrent, drift refusal; single-admin and audit-append-only enforcement; privilege audit; install fail-closed | Real PostgreSQL |
| test_v1_security.js | 20 | Admin login, lockout, sessions, CSRF, origin, rate limit (60 parallel), headers, error safety, settings, audit, maintenance | Real PostgreSQL + real HTTP |
| test_v1_adapters.js | 8 | Node host, static allowlist (no server code/SQL/dotfiles/docs), Vercel-shaped adapter | Real Node host; Vercel runtime **simulated** by a request/response harness |
| test_v1_library.js | 6 | Genres, movies, optimistic locking, presigned upload, confirm checks (size/type/magic bytes), publish rules, public catalog | Real PostgreSQL; R2 **simulated** (local SigV4-verifying stand-in; signer verified against AWS's published vector) |
| test_v1_users.js | 6 | Register/login/lockout/reset/verify/delete, no enumeration, sessions, Google ID-token verification | Real PostgreSQL; Google **simulated** (locally signed RS256 tokens + injected JWKS) |
| test_v1_premium.js | 11 | Queue/reservation/entitlement state machine, 14-player race, duplicate/replayed requests, timeouts, ad credits, SSV HMAC callbacks, maintenance | Real PostgreSQL; ad network **simulated** by signed callbacks |
| test_v1_ops.js | 4 | Real `pg_dump`/`pg_restore` backup, restore + run app on restored DB, corrupt/wrong-key/live-DB refusals, encrypted backup, DR drill, least-privilege refusals, analytics rollups | Real PostgreSQL + real pg tools |
| test_v1_apisec.js | 3 | Pinned list of public write routes; every other route 401 anonymously; credentials not interchangeable; **fuzz: 1,889 hostile requests across every route, 0 server errors, 0 leaks** (it found and I fixed a NUL-byte 500); body-size/malformed transport | Real PostgreSQL + real HTTP |
| test_v1_dashboard.js | 11 | Chromium: login, all ten sections, library CRUD with poster+subtitle upload, provider->authorization->slot->queue chain with two real players, settings edit/reset, ad secret show-once/rotate, users suspend/reactivate, audit filters, integrity, XSS inertness, session expiry bounce, 390 px layout, CSP/console errors | Real Chromium + real Node host + real PostgreSQL; R2 **simulated** (TLS stand-in) |
| test_v1_player_page.js | 6 | Chromium: sign-in gate, register + e-mail verification, unverified block, seat -> ad -> active -> launch token verified, queue promotion between two players, password reset | Real Chromium/PostgreSQL; ads = built-in QA test provider |
| test_v1_game_bridge.js | 5 | Real `cinema/core.js` validator accepts every record the bridge produces; bridge dormant (zero requests) by default; both switches required; failure falls back | Real server + real game code in a VM sandbox (not a browser game session) |

Bugs found by these tests and fixed during the build include: NUL bytes in query/body caused a 500; stale `version` after artwork upload made Publish fail (editor now refreshes on close); poster-less publish, delete-while-published and inactive-provider rules were all confirmed enforced.

## B. Existing game regression (33 original suites, original repo vs this build)
Run sequentially on a fresh copy of this build and compared with a run of the untouched original repository in the same environment.

| Suite | Original repo (exit, pass/fail lines) | With this build | Same? |
|---|---|---|---|
| test_admin_library.py | 0, 37/0 | 0, 37/0 | yes |
| test_arcade.js | 0, 0/0 | 0, 0/0 | yes |
| test_arcade.py | 1, 71/2 | 1, 71/2 | yes |
| test_audio.py | 0, 61/0 | 0, 61/0 | yes |
| test_breakables.py | 1, 0/0 | 1, 0/0 | yes |
| test_chat_shortcuts.py | 0, 31/0 | 0, 31/0 | yes |
| test_cinema.js | 0, 23/0 | 0, 23/0 | yes |
| test_cinema.py | 1, 196/1 | 1, 195/2 | flaky (see note) |
| test_cinema_drive.py | 0, 46/0 | 0, 46/0 | yes |
| test_clothing.py | 1, 1/0 | 1, 1/0 | yes |
| test_emotes.js | 0, 39/0 | 0, 39/0 | yes |
| test_emotes.py | 0, 56/0 | 0, 56/0 | yes |
| test_farming.py | 1, 0/0 | 1, 0/0 | yes |
| test_hall.py | 1, 49/1 | 1, 49/1 | yes |
| test_hall_tv.py | 0, 22/0 | 0, 22/0 | yes |
| test_hevc.py | 0, 136/0 | 0, 136/0 | yes |
| test_hud_neogeo.py | 0, 48/0 | 0, 48/0 | yes |
| test_library.py | 1, 8/0 | 1, 8/0 | yes |
| test_link.py | 0, 32/0 | 0, 32/0 | yes |
| test_littlejs_arcade.py | 0, 22/0 | 0, 22/0 | yes |
| test_map.py | 0, 17/0 | 0, 17/0 | yes |
| test_mobile.py | 1, 58/1 | 1, 58/1 | yes |
| test_profile.py | 0, 15/0 | 0, 15/0 | yes |
| test_relay.py | 0, 51/0 | 0, 51/0 | yes |
| test_seats.py | 0, 43/0 | 0, 43/0 | yes |
| test_security_api.js | 0, 28/0 | 0, 28/0 | yes |
| test_security_csp.py | 0, 14/0 | 0, 14/0 | yes |
| test_security_xss.py | 0, 6/0 | 0, 6/0 | yes |
| test_social.py | 1, 24/0 | 1, 24/0 | yes |
| test_tictactoe.py | 1, 5/0 | 1, 5/0 | yes |
| test_treadmill.py | 0, 57/0 | 0, 57/0 | yes |
| test_ui_modern.py | 0, 24/0 | 0, 24/0 | yes |
| test_weapons.py | 1, 0/0 | 1, 0/0 | yes |

Result: **32 of 33 suites identical to the original; no regressions.** `test_cinema.py` shows 195/2 vs 196/1 on one run: the seek-bar drag check is flaky on the **original** repository too (the pristine repo also gave 195/2 on an earlier run). The pre-existing failures (arcade 2, hall 1, mobile 1, cinema seek-bar, and the suites that exit 1 without output) exist identically before and after. Some depend on Ably and the emulator CDN, which the sandbox blocks (proxy logged 403s to `cdn.emulatorjs.org` and `*.ably*.com`), so **multiplayer/relay and emulator behaviour could not be verified against the real services**; the relay/link suites that run locally (`test_relay.py`, `test_link.py`, `test_cinema_drive.py`, `test_hevc.py`) pass identically.

## C. Coverage limits of the browser suites
See `KNOWN-ISSUES.md` ("Additions after review") for exactly which dashboard controls were and were not clicked in a browser, and `TESTING-CHECKLIST.md` for what to do yourself. Browser suites need Playwright installed (not in `package.json`).

## D. Not run / not verified
Neon, live R2, live Ably, live Google, Vercel deployment, Docker build, a real ad network, Firefox/Safari, any load/performance test beyond the 14-player race.
