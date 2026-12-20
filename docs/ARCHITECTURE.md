# Architecture

```
browser ──► /admin-dashboard/  (static SPA, ten sections)        browser ──► /premium/ (player page)
                 │ fetch /api/v1 (cookie + CSRF)                         │
api/v1.js ──► server/adapters/vercel.js ─┐
server/adapters/node.js ─────────────────┴─► server/bootstrap.js ─► server/app.js  (route registry + security pipeline)
 (also serves static + legacy api/*)                 routes/: health, admin-auth, admin-security, admin-settings, jobs,
                                                              library, player, admin-manage
                                                     services/: settings, ratelimit, users, library, r2, premium, ads, providers,
                                                              analytics, integrations (ably/google/mail)
                                                     auth/: argon2id passwords, admin + player session stores
                                                     ops/backup.js, maintenance.js, scheduler.js
                                                     db/: pool, migrate, grants, migrations 0001–0006
```
* Only `adapters/vercel.js` knows Vercel; everything else is plain Node + PostgreSQL (`pg`). Pipeline: headers → config check → route → origin → JSON type → DB rate limit → auth (`none|admin|cron|user`) → CSRF → handler → safe errors.
* **Premium engine:** waiting → offered → reserved → active → ended. All mutations in one transaction under an advisory lock, DB clock for every deadline, lazy reaping on every status call plus maintenance. Constraints (unique open reservation per user and per slot, shape CHECKs, composite FKs, triggers) make illegal states unstorable.
* **Ads:** reward only from a verified server-side event (HMAC callback, or the QA test provider when enabled).
* **Library:** metadata in PostgreSQL; movie files stay on Google Drive/YouTube/direct URL; R2 holds images and subtitles only, via short-lived presigned PUT; optimistic `version` column prevents lost updates.
* **Game integration:** `cinema/library_v1.js`, dormant unless `CINEMA_CONFIG.v1Library` and the server flag `flags.library_backend=v1` are both on, falls back to the old path on any problem. Premium is a separate page the game may link to.
* **Legacy:** old KV library, `/api/*` endpoints, in-game admin and Cinema are untouched.
