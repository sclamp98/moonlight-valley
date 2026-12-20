# Moonlight Valley — security notes

Scope audited: the whole repo (static game, `api/*` serverless functions, service worker, save import, cinema/co-op code). The legacy game surface has **no database, user accounts, payments or uploads** (its only admin is the in-game library admin). As of Phase 0 a separate **v1 backend** (`server/`, `api/v1.js`) adds a PostgreSQL database and a server-side-session admin API; see the "v1 backend" section below. SQL-injection, auth and CSRF issues apply to that part only. The server makes **no outbound requests** (no SSRF surface).

## Findings and fixes

| # | Finding | Fix | Verified by |
|---|---|---|---|
| 1 | Imported save files could carry HTML in profile fields that was rendered with `innerHTML` (stored XSS, reproduced on the original code) | Validate/clean every profile on import and on load; escape ids in markup (`profile.js`) | `tools/test_security_xss.py` (original: 5 FAIL, fixed: all pass) |
| 2 | Service worker would forward the Google Drive OAuth token to any base URL it was told about | Only `https://www.googleapis.com` (localhost only when the SW itself runs on localhost) (`cinema-sw.js`) | Drive suite 46/46 |
| 3 | `/api/room` and `/api/auth` had no abuse limits, accepted any method/body size, leaked raw errors | Method + Origin checks, JSON-only, 2 KB body cap, strict input validation, per-IP and global rate limits, generic errors, `no-store`, no CORS headers (`api/_mv.js`, `room.js`, `auth.js`) | `tools/test_security_api.js` |
| 4 | No security headers | `vercel.json`: CSP, HSTS, nosniff, frame-ancestors/X-Frame-Options, COOP, Referrer-Policy, Permissions-Policy | `tools/test_security_csp.py`, `MV_CSP=1 tools/test_hevc.py` |
| 5 | Inline script in `index.html` blocked a strict CSP | Moved to `mv-env.js` | page boot test |
| 6 | Dev/tooling files would be published | `.vercelignore`, `.gitignore` (secrets) | — |

Ably tokens are issued for one channel only (`mv:<roomId>`) with publish/subscribe/presence; one room's invite cannot reach another room (no IDOR, tested).

## Cinema Library (added)
The Movie Library lets a player paste their own poster image URL, direct video link, and subtitle URL — by
design there is no fixed list of "supported" hosts for any of those (a player's Drive-adjacent video might be
hosted anywhere). `vercel.json`'s `img-src`, `media-src` and `connect-src` were widened from a fixed host list
to any `https:` origin to allow this; plain `http:` stays blocked (the game is HTTPS-only), and `script-src`/
`frame-src`/`object-src`/`frame-ancestors` are untouched — a pasted URL can only ever be fetched as image/video/
subtitle data, never executed as script or framed in. This is a real, intentional loosening (not a mistake): it
trades "we can't vouch for every poster/video/subtitle host" for the feature actually working for arbitrary
links, the same trade the pre-existing Google Drive / YouTube / Ably allowances already made for those specific
services. `tools/test_security_csp.py` was updated to match (its old "foreign-host image is blocked" negative
control is now a plain-http negative control instead, since https images are allowed on purpose).
No new secret or credential is introduced: Google Drive access for a Library entry still goes through the
existing client-side OAuth token flow (`cinema/gdrive.js`), never a server; "Room Library" sync reuses the
existing co-op link (Ably relay / direct WebRTC) exactly as cin:state/chat already do, with every incoming
record re-validated (`CinemaCore.validateLibMovie`) and ownership checked against the real sender connection id,
never a claimed field (`cinema/library.js`).

## Deploy checklist
1. Env vars in Vercel: `ABLY_API_KEY`, `MV_ROOM_SECRET` (long random), optional `MV_ALLOWED_ORIGINS` (comma-separated extra origins).
2. In Ably, restrict the key's capability to `publish, subscribe, presence` on `mv:*`. Rotate both secrets if they were ever committed or shared.
3. The in-memory rate limiter is best effort (serverless instances don't share memory). Add a Vercel Firewall rate-limit rule on `/api/*` (e.g. 30 requests/min per IP) for a hard limit.
4. After deploying, open the game, the cinema, co-op, YouTube, a Drive video and the Neo Geo cabinet and check the browser console for CSP messages.

## Residual risks (not fixed)
- **Invite code = credential.** Anyone with it can join that room for 12 h. The two-player limit is enforced client-side only.
- **Neo Geo iframe** uses `sandbox="allow-scripts allow-same-origin"` and loads a third-party CDN (EmulatorJS); a compromised CDN could run script on the game origin. Not changed because it can't be tested here; self-hosting the emulator would remove this.
- **Ably SDK 1.2.50** (2022) is old; update and re-test co-op.
- The CSP allowances for YouTube, EmulatorJS, Google sign-in and Ably were written from the code and are **untested against the real services** (no network here). Check the console after deploy.


## v1 backend (administrator controls; the full v1 review is in `docs/SECURITY-REVIEW.md`)

The bullets below were written for the Phase 0 foundation and cover the administrator path. Player accounts, premium access, uploads, ads, backups and the dashboard are covered in `docs/SECURITY-REVIEW.md`.

- **Single admin**, enforced in the database (unique index, installation singleton, delete/truncate triggers) and fail-closed at runtime (503 `not_installed` unless exactly one admin and a matching installation record exist).
- **Sessions** are server-side; only a SHA-256 of the token is stored. Cookie `__Host-mv_admin_sid`: HttpOnly, Secure, SameSite=Strict, Path=/. Idle and absolute expiry, session cap, revocation.
- **CSRF**: per-session token in `X-CSRF-Token` on every state-changing admin call, plus same-origin (Origin/Sec-Fetch-Site) checks and JSON-only bodies. No CORS headers are ever sent.
- **Passwords**: argon2id (legacy scrypt hashes are accepted and upgraded on first login). Login is rate limited per IP and per account with timed lockout; failures are indistinguishable.
- **SQL**: parameterised queries only. **Errors**: generic bodies with a request id; details only in server logs. **Audit log**: append-only (DB trigger); IPs stored only as keyed hashes; sensitive keys redacted.
- Secrets live only in host environment variables (see `.env.example`, `docs/ENV.md`). Report issues privately to the repository owner.
