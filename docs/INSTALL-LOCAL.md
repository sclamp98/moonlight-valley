# Run the whole system locally

You need Node 22+ (24 recommended), PostgreSQL 14+ with `pg_dump`/`pg_restore`, and for browser tests Chromium via Playwright.

```
npm ci
# 1. a throwaway database
createdb moonlight_dev                      # or any Postgres you own
export DATABASE_URL_DIRECT=postgres://localhost/moonlight_dev
export DATABASE_URL=$DATABASE_URL_DIRECT    # local dev only; production uses the least-privilege role
export SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32)
export CRON_SECRET=$(openssl rand -base64 32)
export MV_COOKIE_SECURE=false               # plain http on localhost only
# 2. schema + administrator
npm run v1:migrate
ADMIN_EMAIL=you@example.com npm run v1:install-admin -- --password-stdin
npm run v1:verify-install
# 3. serve game + API + dashboard + premium page
npm run v1:serve                            # http://localhost:8080
```
* Game: `http://localhost:8080/` (unchanged; uses its old library until you flip the flags).
* Admin dashboard: `http://localhost:8080/admin-dashboard/`
* Premium page: `http://localhost:8080/premium/` (turn on `flags.premium_enabled` and `ads.test_provider_enabled`, create a provider, approve an authorization, add a slot and a test ad provider; walk-through in the dashboard sections in that order).
* Verification and reset e-mails appear in Security and System Settings → System → Email outbox (non-production).

## Tests
```
npm run v1:test                              # all v1 suites; starts its own throw-away PostgreSQL (needs the postgres binaries, default /usr/lib/postgresql/16/bin)
node --test tools/test_v1_dashboard.js       # Playwright: dashboard
node --test tools/test_v1_player_page.js     # Playwright: premium page
```
Legacy game suites are the existing `tools/test_*.py|js` (unchanged).

## Local R2 / Ably / Google
None are needed to run. Without R2 the dashboard's upload buttons report "storage not configured"; without Ably the premium page polls; without Google the sign-in button is hidden.
