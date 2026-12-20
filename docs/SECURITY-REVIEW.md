# Security documentation and review

Scope: everything under `server/`, `admin-dashboard/`, `premium/` and the new migrations. The legacy game and `api/*` endpoints were **not** modified apart from the listed hook, and were not re-audited.

## Controls and where they are tested
| Area | Control | Evidence |
|---|---|---|
| Admin auth | Single admin, argon2id, server-side sessions (hashed token, idle + absolute expiry), lockout, constant-time failure path, `__Host-` cookie | `test_v1_security.js` |
| Player auth | Separate cookie and session table, argon2id, lockout, reset revokes sessions, no account enumeration, verified-email gate, suspension | `test_v1_users.js`, `test_v1_player_page.js` |
| CSRF | Per-session token in `X-CSRF-Token` on every state-changing call + Origin check + JSON-only content type | `test_v1_security.js`, `test_v1_apisec.js` (fuzzer sends hostile requests with valid tokens) |
| Authorization | Every route declares `none|admin|cron|user`. Pinned list of the only public write endpoints; all others must return 401 anonymously; admin cookie does not open player routes and vice versa; cron endpoint accepts only the cron secret | `test_v1_apisec.js` test 1 |
| Input validation | Central schema validator (types, bounds, enums, UUIDs), size limits (413), NUL bytes rejected (found and fixed by the fuzzer), prototype pollution inert | `test_v1_apisec.js` fuzz: 1889 hostile requests, zero 5xx, zero leaked internals |
| Rate limiting | DB-backed fixed windows (shared across instances): general, login, register, events, callbacks, token verify | `test_v1_security.js` (60 parallel hits count exactly) |
| Sessions | Expiry, revocation, concurrent logout, reset/suspend revoke | security + users tests |
| Concurrency | Single advisory-lock transaction for all premium state changes; DB constraints make double-booking unstorable | `test_v1_premium.js` (14 simultaneous players, duplicate and replayed requests) |
| Replay | Ad callbacks: HMAC, timestamp skew, nonce, unique `(provider, txn)`, redelivery idempotent; launch tokens rotate; entitlements expire | premium tests |
| File uploads | Presigned PUT with signed content-type, short expiry; confirm step re-checks size/type/magic bytes; SVG refused; orphans swept | `test_v1_library.js` |
| Secrets | AES-256-GCM sealed (AAD-bound) provider/ad secrets, shown once, never logged (audit redaction), never in the frontend | tests + `test_v1_dashboard.js` ("secret is not left in the page") |
| Database | Least-privilege role audited by `grants.js`; the **entire** test suite runs the app as that role; single-admin and audit-append-only enforced by triggers/privileges | `test_v1_db.js`, harness |
| Static serving | Allowlist: no `server/`, `tools/`, `docs/`, SQL, dotfiles, manifests; dashboard served `no-store`, `noindex`, CSP `script-src 'self'` (no inline) | `test_v1_adapters.js`, `test_v1_dashboard.js` |
| XSS | Dashboard and premium page build DOM with `textContent` only; stored hostile titles/genres verified inert in Chromium | `test_v1_dashboard.js` |
| Transport | HSTS, nosniff, frame-ancestors none, referrer policy (existing `vercel.json`) | — |

## Residual risks and recommendations
1. `connect-src` in the existing CSP allows any `https:`; kept because the legacy game needs it. Tightening is a separate decision.
2. The existing `Permissions-Policy` header contains an unrecognised `bluetooth` feature (Chromium logs a warning); harmless, left untouched.
3. The Drive player uses a restricted OAuth scope; see `LAUNCH-READINESS-GOOGLE-DRIVE.md`.
4. Admin has no second factor. Recommended before public launch (TOTP is a natural follow-up).
5. A real ad network integration needs its own review (callback format, fraud signals); only the generic HMAC verifier and a QA provider exist.
6. No external penetration test was done; this is a developer review plus automated adversarial tests.
