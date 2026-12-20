# Tests that need real services (run these on your side before launch)

Everything below was **not** executed in the build environment. Tick each off on a **Preview/staging** deployment, never first on production.

1. **Neon:** create a branch DB; `v1:migrate`, `v1:db-role`, `v1:install-admin`, `v1:verify-install`; run `npm run v1:test` against a scratch Neon database if you can (the suites create/drop their own databases and need `CREATEDB`); confirm `/api/v1/health` 200 over the pooled URL.
2. **Vercel Preview:** `/api/v1/health` works (rewrite); `/server/app.js`, `/package.json`, `/docs/ENV.md` are not served; `/admin-dashboard/` loads with `Cache-Control: no-store`; the **game still loads and legacy `/api/*` still works on Node 24**.
3. **Browser cookies:** admin login/reload/logout on the real domain; cookie flags `HttpOnly; Secure; SameSite`.
4. **R2:** upload a poster, banner and `.vtt` from the dashboard; confirm they display; confirm an upload with the wrong type is refused; confirm CORS rule needed.
5. **Cron:** call `/api/v1/jobs/maintenance` with the bearer secret; see it under System → Background jobs.
6. **Ably (optional):** configure key; confirm `GET /api/v1/premium/realtime-token` returns a subscribe-only token for the player's own channel.
7. **Google sign-in:** add the origin to the OAuth client; sign in with a test account.
8. **Mail relay:** point `MV_MAIL_HTTP_URL` at your provider; register and confirm the e-mail arrives.
9. **Backup drill:** `v1:backup --encrypt`, then `v1:restore --verify` on the managed Postgres.
10. **Game integration (only when you decide):** flip `flags.library_backend=v1` and `v1Library` on staging; check Cinema library, Drive and YouTube playback, HEVC, co-op.
11. **Docker:** `docker build` and run with `--env-file`.
