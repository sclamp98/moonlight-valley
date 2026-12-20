# Environment variables (v1 backend)

Names and meaning only. **Never commit values.** Set them in the host's environment settings (Vercel project settings, or your Node host / Docker `--env-file`). The game, Cinema, old library and in-game admin need **none** of these. Template: `.env.example`.

## Core (required for the v1 API)
| Variable | Notes |
|---|---|
| `DATABASE_URL` | Connection string of the **least-privilege application role** (never the owner, never a superuser). On Neon use the pooled host. |
| `DATABASE_URL_DIRECT` | Owner/direct connection for migrations, role setup, backup, restore. Falls back to `DATABASE_URL`. Never set it on the running web process if you can avoid it. |
| `SECRETS_ENCRYPTION_KEY` | >= 32 random bytes, base64 or hex (`openssl rand -base64 32`). Derives: IP-hash key, AES-256-GCM key for provider/ad secrets, backup-encryption key. **Losing it makes stored provider secrets and encrypted backups unreadable. Keep a copy in your password manager.** |
| `CRON_SECRET` | Bearer token for `/api/v1/jobs/maintenance`. |

## Behaviour
| Variable | Notes |
|---|---|
| `MV_PUBLIC_BASE_URL` | https origin used in e-mailed links. |
| `MV_APP_ROLE` | Name of the app DB role; `v1:migrate` re-applies its grants. |
| `MV_TRUST_PROXY` | `1`/`0`. Default on when `VERCEL` is set. Enable only behind a proxy that overwrites `X-Forwarded-For`. |
| `MV_ALLOWED_ORIGINS` | Extra comma-separated origins allowed to call the API (default same-origin). |
| `MV_COOKIE_SECURE` | `false` **only** for plain-HTTP local development (also drops the `__Host-` cookie prefix). Default true. |
| `DB_POOL_MAX` | Connections per instance (default 5). |
| `PORT` | Node host port (default 8080). |
| `MV_MAINTENANCE_INTERVAL_SEC` | In-process maintenance timer on the Node host (default 60, min 5). |
| `NODE_ENV` | `production` hides mail bodies in the dashboard outbox and tightens startup checks. |

## Integrations (each optional; the dashboard shows which are configured)
| Variable | Feature |
|---|---|
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Poster / banner / subtitle uploads via presigned PUT. Without them uploads answer 503 `storage_not_configured`. |
| `R2_PUBLIC_BASE_URL` | Optional public domain for the bucket. |
| `R2_ENDPOINT_HOST`, `R2_ENDPOINT_SCHEME` | Stand-in endpoints for tests only. |
| `ABLY_API_KEY`, `ABLY_REST_HOST` | Optional "your turn" pings to the premium page (the page polls anyway). Same key the legacy game uses. |
| `GOOGLE_CLIENT_ID` | Player "Sign in with Google" (ID-token verification, no client secret). |
| `MV_MAIL_HTTP_URL`, `MV_MAIL_HTTP_TOKEN`, `MV_MAIL_FROM` | HTTP mail relay for verify/reset e-mails. Without it mail stays in `email_outbox` (operators can read it in the dashboard outside production). |

## Install / ops time only
`ADMIN_EMAIL`, `MV_ADMIN_PASSWORD_HASH` (install), `PGSSLMODE`, `PG_BIN` (backup/restore: directory containing `pg_dump`/`pg_restore`), `PGPASSWORD` (never needed if the URL carries it).

## Feature switches (stored in the database, edited in the dashboard, NOT env vars)
`flags.library_backend` (`legacy` default / `v1`), `flags.premium_enabled` (default off), `ads.test_provider_enabled` (default off), `users.registration_open`, and every premium rule (ads per unlock 3, minutes 60, capacity 5, queue on, heartbeats, timeouts).
