# Installation and deployment

Nothing in this package deploys itself. You decide when and where. Vercel is only the **development** host; every step below also works on any Node 24 host or Docker.

## 0. Requirements
Node 24.x (`.nvmrc`), PostgreSQL 14+ (tested on 16; Neon works but was **not** tested here), `pg_dump`/`pg_restore` on the machine that runs backups. Node 22 also runs the code (tests pass on it); 24 is the pinned target.

## 1. Database and least-privilege role
As the database owner (a normal role that owns the database, **not** `postgres`/superuser):
```
export DATABASE_URL_DIRECT='postgres://owner:…@host/db?sslmode=require'
npm ci
npm run v1:migrate                                   # 0001…0006, atomic, checksummed, safe to repeat
printf '%s' "$APP_ROLE_PASSWORD" | npm run v1:db-role -- --role mv_app --password-stdin
```
`v1:db-role` creates/refreshes `mv_app` with: CRUD on application tables; **no** DDL, **no** TRUNCATE; `schema_migrations` read-only; `admin_users` SELECT+UPDATE only; `installation` SELECT only; `audit_logs` SELECT+INSERT only. It prints the audit of what it may and may not do. Put that role's URL in `DATABASE_URL` for the running app and set `MV_APP_ROLE=mv_app` so later migrations re-grant automatically.

## 2. Install the single administrator
```
ADMIN_EMAIL=you@example.com npm run v1:install-admin -- --password-stdin
npm run v1:verify-install                            # must say OK
```
Until verify-install passes the API answers 503 `not_installed` (fail closed). Rotate with `npm run v1:rotate-admin`.

## 3. Secrets and configuration
Generate `SECRETS_ENCRYPTION_KEY` and `CRON_SECRET` (`openssl rand -base64 32`), set variables from `docs/ENV.md`. Restart. Open `/admin-dashboard/`, sign in, check **Security and System Settings → System** for warnings.

## 4. Cloudflare R2 (posters, banners, subtitles)
1. Create a bucket (private is fine). Create an **R2 API token limited to that bucket**, Object Read & Write. Set `R2_*` variables.
2. Add a **CORS rule** on the bucket, otherwise browser uploads fail:
```
[{"AllowedOrigins":["https://YOUR-SITE"],"AllowedMethods":["PUT","GET","HEAD"],"AllowedHeaders":["content-type"],"ExposeHeaders":["ETag"],"MaxAgeSeconds":3600}]
```
3. Optional: attach a custom domain and set `R2_PUBLIC_BASE_URL`; otherwise signed GET links are used. The server checks every upload (size, declared type, magic bytes) before it can be attached; SVG is refused. **Live R2 has not been tested in this build** (see KNOWN-ISSUES).

## 5. Google
* **Drive player (existing):** unchanged. See `LAUNCH-READINESS-GOOGLE-DRIVE.md`.
* **Player sign-in (optional):** create an OAuth *Web* client, add your origin under Authorized JavaScript origins, set `GOOGLE_CLIENT_ID`. No secret is used or stored.

## 6. Scheduling (maintenance)
Maintenance expires reservations, promotes the queue, rolls up analytics, purges old rows/sessions, sweeps orphan uploads and sends queued mail. State correctness does **not** depend on it (status calls also advance the queue), but run it every minute or two:
* **Node host / Docker:** runs in-process every `MV_MAINTENANCE_INTERVAL_SEC` (60 s).
* **Vercel:** no cron is configured (Hobby allows one per day). Use any external scheduler to call `GET|POST /api/v1/jobs/maintenance` with `Authorization: Bearer $CRON_SECRET`, or add a Vercel cron on a paid plan. Monitor: the dashboard flags maintenance as stale after 3 hours.

## 7. Hosting options
* **Node/Docker:** `node server/adapters/node.js` (or `docker build -t mv . && docker run -p 8080:8080 --env-file .env mv`). Terminate TLS in front; cookies are `Secure`/`__Host-`. The server serves the game with an allowlist (never `server/`, `tools/`, SQL, docs, dotfiles).
* **Vercel:** `vercel.json` rewrites `/api/v1/*` to `api/v1.js` and redirects `/server`, `/docs`, `package*.json`, `/Dockerfile`. `engines.node=24.x` switches **all** functions to Node 24: test on a Preview deployment first.

## 8. Turning things on (only when you decide)
Dashboard → Premium Access → Feature flags: `flags.premium_enabled`; `flags.library_backend=v1` plus `window.CINEMA_CONFIG.v1Library = true` in `cinema/config.js` makes the game read the new library. Both default off; the game is byte-for-byte on its old path until then. Roll back by flipping either switch.

## 9. Upgrading and rollback
Migrations are forward-only and additive. Take a backup first (`BACKUP-RESTORE.md`). To roll back application code, restore the previous build; the old code ignores new tables.
