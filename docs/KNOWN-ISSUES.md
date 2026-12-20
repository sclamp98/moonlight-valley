# Known issues and limitations (honest list)

## Not verified against the real service (could not be reached from the build environment)
* **Neon PostgreSQL:** everything ran on a real local PostgreSQL 16. Pooler behaviour is designed for (transaction-scoped locks only) but unproven.
* **Cloudflare R2:** a local stand-in that checks SigV4 signatures (the signer matches AWS's published test vector) was used. Real bucket CORS, token scope and signed-GET behaviour are unproven.
* **Ably:** publish/token code is simulated only. The premium page works by polling; realtime is an optimisation.
* **Google sign-in:** tested with locally signed ID tokens against an injected JWKS, not Google's servers. The Google script load in the browser is untested.
* **Vercel runtime:** the Vercel adapter was exercised with a Vercel-shaped request/response harness, not deployed. The Node 24 engine switch is untested on Vercel.
* **Docker:** `Dockerfile` written, **not built** (no Docker in the build environment).
* **Real ad network:** none integrated. The generic HMAC callback and the QA test provider are tested; a real network's player SDK needs `window.MV_AD_RENDERERS[slug]` written for it.
* **Mail:** outbox only; the HTTP relay path is tested against a stub.

## Product limitations
* Premium Content depends on you holding the right to offer each provider's service; the system gates **access to your own authorized seats**, it does not share consumer accounts and does not bypass any DRM.
* Backups/restore are CLI-only by design.
* No admin 2FA; single administrator by design.
* Library v1 subtitles/posters are served from R2 URLs; cross-origin `<track>` playback needs the bucket to send CORS headers for the game origin (documented in DEPLOYMENT §4). The game bridge maps only the first genre as the legacy "category".
* The dashboard has no i18n and was browser-tested in Chromium only (desktop and 390px width).
* Analytics retention default 90 days; rollups keep daily counts only.

## Pre-existing failures in the original repository (unchanged by this work)
`test_arcade.py` (2), `test_hall.py` (1), `test_mobile.py` (1), `test_cinema.py` (seek-bar, 1-2); `test_breakables`, `test_clothing`, `test_farming`, `test_library`, `test_social`, `test_tictactoe`, `test_weapons` exit non-zero on the untouched repo. The sandbox blocks Ably and the emulator CDN, which affects some of these. See TEST-RESULTS.md for before/after.

## Additions after review (corrections to earlier completeness claims)
* **Browser-test depth:** the dashboard is real code on all ten sections and every control calls a real API route covered by API tests, but not every button was clicked in a browser. Browser-driven: login/logout/expiry, library CRUD with uploads, provider/authorization/offering create, slot create, queue promotion, settings edit/reset, ad secret show-once/rotate, user suspend/reactivate/sign-out, audit filters, integrity, XSS inertness. **Not clicked in a browser:** provider/offering edit+delete, authorization revoke, slot enable/disable/delete, ad provider edit/delete, genre rename/delete, remove poster/subtitle, mark-verified, revoke other admin session, audit "Load more", Clear queue. See `TESTING-CHECKLIST.md` section 3.
* **Secure-cookie browser path:** browser suites ran over plain HTTP with `MV_COOKIE_SECURE=false`.
* **Playwright is not in `package.json`** (the two Chromium suites need it installed separately).
* Chromium only; no Firefox/Safari.
* `.env.example` still has two comment lines saying "Phase 0+" (cosmetic).
