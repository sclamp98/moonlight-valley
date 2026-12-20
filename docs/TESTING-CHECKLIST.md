# Independent testing checklist

Work in a scratch copy. Nothing here touches production. Tick each item; note failures with the exact output. **"Executed by me"** means I ran it in my environment (see `TEST-RESULTS.md`); **"Not executed"** means you are the first to try it.

## 0. Prerequisites (these were pre-installed in my environment, so verify them on yours)
- [ ] Node 22+ (24 recommended), `npm ci` succeeds. **Executed by me on 22.23.5 and 24.24.0.**
- [ ] PostgreSQL 14+ binaries (`initdb`, `pg_ctl`, `pg_dump`, `pg_restore`); set `PG_BIN=/path/to/bin` if not under `/usr/lib/postgresql`. The test harness creates its own temporary cluster (as OS user `postgres` if you run as root). Alternative: `TEST_DATABASE_URL` pointing at a server where your role has CREATEDB.
- [ ] **Playwright is NOT listed in `package.json`.** For the two browser suites run `npm i --no-save playwright && npx playwright install chromium`. For the original Python suites you also need Python Playwright.
- [ ] Unzip the ZIP **over a copy of your repository** (omitted binaries come from your repo). Run the commands in `docs/BASELINE-VERIFICATION.md`; the scope guard must print `OK`.

## 1. Automated suites (expected: 98 tests, 0 fail)
- [ ] `npm run v1:test` (all v1 suites except nothing is skipped; includes Chromium suites, so prerequisite above is needed). Expect `# tests 98 # pass 98`.
- [ ] Repeat on the other Node major (22 vs 24).
- [ ] Individually, to localise failures: `node --test tools/test_v1_db.js` (18), `…_security.js` (20), `…_adapters.js` (8), `…_library.js` (6), `…_users.js` (6), `…_premium.js` (11), `…_ops.js` (4), `…_apisec.js` (3), `…_dashboard.js` (11), `…_player_page.js` (6), `…_game_bridge.js` (5). A suite that fails can leave the process hanging; it is not a product hang.
- [ ] Existing game suites: run the original `tools/test_*.py|js` before and after on your side; expect the same results as your pre-existing baseline. Mine: 32/33 identical, `test_cinema.py` seek-bar flaky on the original too.

## 2. Manual local run (docs/INSTALL-LOCAL.md)
- [ ] Migrate twice (second run reports nothing pending); `v1:migrate:status` shows 0001-0006.
- [ ] `v1:db-role`, point `DATABASE_URL` at the app role; `v1:install-admin`, `v1:verify-install` prints OK.
- [ ] Start `npm run v1:serve`; **the game at `/` loads and plays exactly as before** (existing library, Cinema, Drive/YouTube, multiplayer). *Not executed by me against live Ably/Drive.*
- [ ] `/api/v1/health` 200. `/server/app.js`, `/package.json`, `/docs/ENV.md`, `/.env` all 404.

## 3. Dashboard, click-through (each of the ten sections)
Items marked (B) were driven by my browser tests; the rest are API-tested only, **no one has clicked them in a browser yet**.
- [ ] Login wrong password refused (B); right one works (B); sign-out (B); revoke the session in the DB or from another tab, next click returns to login (B).
- [ ] **Overview**: counts and system panel render; warnings appear when R2/maintenance/backups are absent (B renders).
- [ ] **Movie Library**: create (B), edit fields and save, publish/unpublish (B), archive, search/filter (B), delete only when not published (B), genres add (B) / rename / delete, poster + banner + subtitle upload (B, to a stand-in R2; **real R2 not executed**), remove poster, remove subtitle, publish without poster is refused (B via API).
- [ ] **Premium Access**: edit rule and see it persist (B); reset to defaults (B); flip `flags.premium_enabled` (B); End-now on a live session (B).
- [ ] **Provider Management**: create (B), edit + activate (needs a landing URL) (B), authorization create/approve (B), revoke (live sessions on its slots end), offering create (B) / edit / delete, delete provider.
- [ ] **Session Pool**: create slot (B), disable/enable, delete; enabling under an unapproved authorization is refused.
- [ ] **Waiting Queue**: shows a waiting player (B), promotes when a seat frees (B), Clear queue, Remove one.
- [ ] **Analytics**: period switch (B), charts render with data after some activity.
- [ ] **Advertising**: create SSV provider, secret shown once (B), rotate (B), edit min-watch, enable/disable, delete; stats table.
- [ ] **Users and Activity**: search (B), open (B), suspend and player cannot sign in (B), reactivate (B), mark verified, sign out everywhere (B).
- [ ] **Security and System**: integrity all green (B), audit filters (B) and Load more, revoke another admin session, System tab (jobs, backups, outbox), All-settings tab shows `flags.library_backend = legacy` (B).
- [ ] Cookies in a real browser over **HTTPS** with `MV_COOKIE_SECURE` unset: my browser tests used plain HTTP with `MV_COOKIE_SECURE=false`; the `__Host-` Secure cookie path in a real browser is **not executed**.
- [ ] Mobile width (390 px) and a second browser (Firefox/Safari): I only ran Chromium.

## 4. Player page `/premium/`
- [ ] Register (same message for a new and an existing address) (B); verification link from the dashboard outbox (B); join blocked until verified (B).
- [ ] Seat -> watch test ad (needs a `test` ad provider row + `ads.test_provider_enabled`) -> active -> launch opens provider URL with `mv_token` (B); `POST /api/v1/premium/verify-token` returns valid (B).
- [ ] Second player queues, is offered the seat when the first ends (B); accept; offer expiry and heartbeat loss (API-tested; browser timing **not executed**).
- [ ] Password reset (B). **Google sign-in button: not executed.** **Real ad network: none integrated.**

## 5. Game bridge (stays off unless you test it on staging)
- [ ] As shipped, DevTools Network shows **no** request to `/api/v1/` from the game page.
- [ ] On a scratch copy only: set `window.CINEMA_CONFIG.v1Library = true` **and** `flags.library_backend=v1`, publish a movie; Cinema library shows it; YouTube/Drive/direct play; turn either switch off, the old library returns. **Not executed in a real game session** (only the module and validator were tested).

## 6. Backup / restore (docs/BACKUP-RESTORE.md)
- [ ] `v1:backup --encrypt`; `v1:restore --verify --admin-url=…`; restore into a new empty DB then start the app on it; refusals on live DB / non-empty target / wrong key. **Executed by me on local PostgreSQL 16 only; Neon not executed.**

## 7. Security spot checks
- [ ] Anonymous `curl -X POST /api/v1/admin/movies -H 'content-type: application/json' -d '{}'` -> 401; with an admin cookie but **no** `X-CSRF-Token` -> 403.
- [ ] Player cookie against `/api/v1/admin/overview` -> 401; admin cookie against `/api/v1/premium/status` -> 401.
- [ ] `?q=%00` on any list endpoint -> 400 (was a 500 before the fix).
- [ ] Secret scan of the unzipped tree: `grep -rIEn "(secret|token|api[_-]?key)[\"' ]*[:=][\"' ]*[A-Za-z0-9+/_-]{24,}" --exclude-dir=node_modules .` should match nothing outside `tools/test_*` fixtures (fake values such as `test-cron-secret-…` and AWS's public documentation example key `AKIAIOSFODNN7EXAMPLE`); `find . -name ".env" -o -name "*.pem" -o -name "*.dump"` should find nothing. (My own scan of the ZIP found none.)

## 8. Items needing real services (docs/REAL-SERVICE-CHECKLIST.md)
Neon, live R2 (+CORS), Ably, Google sign-in, Vercel Preview (Node 24 switch for legacy functions), Docker build, mail relay: **all not executed by me.**
