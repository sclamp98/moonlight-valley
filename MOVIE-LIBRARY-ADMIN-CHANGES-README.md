# Movie Library — Single Admin-Controlled Library: Changes

Replaces the earlier **Personal Cinema Library** feature ("My Library" /
"Room Library", per-player, no login, anyone could add movies) with the
spec you asked for: **one central library, one Admin account, everyone else
is read-only, no account needed.**

Those two designs are incompatible (self-serve adding vs. one gatekeeper),
so the old feature is fully replaced, not layered on top of.

## ⚠️ Files to delete manually

A diff/zip delivery can't express file deletions. Before applying this
update, delete these 5 files from the old feature — they are no longer
loaded by `index.html` and are dead code if left in place:

- `cinema/library.js`
- `cinema/library_ui.js`
- `tools/test_library.py`
- `tools/fixtures/library_test.srt`
- `LIBRARY-CHANGES-README.md`

## New files

**Backend (`api/`)** — all plain Node (CommonJS), no new npm dependencies:

- `api/_store.js` — central KV (Vercel KV / Upstash Redis REST) read/write for the library, plus a best-effort Ably REST "the library changed" ping.
- `api/_admin.js` — the single-Admin auth primitives: scrypt password verify, HMAC-signed expiring session tokens, cookie helpers, `isAdmin(req)`.
- `api/admin-login.js` — verifies the Admin password, issues the session cookie. Rate-limited.
- `api/admin-logout.js` — clears the session cookie.
- `api/admin-whoami.js` — lets the UI silently restore "you're still logged in as Admin" after a page reload (never trusted on its own for write operations — see Security below).
- `api/library-list.js` — **public**, read-only, returns the published movie list + categories + version.
- `api/library-save.js` — **Admin-only** (re-checked server-side), add/edit a movie, validates every field, bumps the version, pings Ably.
- `api/library-delete.js` — **Admin-only**, removes a movie, bumps version, pings Ably.
- `api/library-token.js` — **public**, issues a **subscribe-only** Ably token scoped to the `mv:library` channel (can never be used to publish/forge a change).

**Frontend (`cinema/`)**:

- `cinema/admin_library.js` — the data/network layer (`CinemaAdminLibrary.Store`): talks to the API above, keeps a small local cache so the grid isn't empty while the first fetch is in flight, keeps per-viewer "Continue Watching" progress in `localStorage` (that's personal viewing history, not library content — never sent to the server), and opens a subscribe-only Ably connection for live updates.
- `cinema/admin_library_ui.js` — the UI (`CinemaAdminLibraryUI.LibraryUI`): the public browse/search/categories/play-now grid for everyone, plus the Admin-only Add/Edit/Delete/Preview dashboard and login modal, gated both in rendering and (for real enforcement) on the server.

**Tools**:

- `tools/hash_admin_password.js` — one-off CLI to turn a plaintext password into the `MV_ADMIN_PASSWORD_HASH` value you put in your environment variables.
- `tools/dev_kv.js` — a tiny standalone stand-in for the Upstash KV REST API, for local testing outside of `tools/dev_api.js`.
- `tools/test_admin_library.py` — the new automated test (see Test Results below).

## Edited files

- `api/_mv.js` — added rate-limit rules for the new endpoints (`adminLogin`, `adminLogout`, `libRead`, `libWrite`, `libToken`); nothing existing changed.
- `cinema/core.js` — added `validateAdminMovie()` (the strict server+client-shared validator for a movie record: id, provider, videoId, title, description, category, year, poster, duration, subtitle — every field length/type/range-checked) and small poster/subtitle validators it uses. The existing `validateLibMovie()` (old feature) and every other export are untouched.
- `cinema/room.js` — replaced the old Library wiring (`new CinemaLibrary.Store(...)` / `new CinemaLibraryUI.LibraryUI(...)`) with the new Store/UI classes. The rest of the Cinema room code — session, relay, chat, providers, Drive — is untouched. `Cinema.library` / `Cinema.libraryUI` keep the same names so nothing else needed to change.
- `index.html` — swapped the two old `<script>` tags for the two new ones, in the same position in the load order.
- `.env.example` — documented the 4 new environment variables (see `MOVIE-LIBRARY-ADMIN-SETUP.md`).
- `tools/dev_api.js` — the local test server gained: default test values for the new env vars, handlers for the 7 new API routes, an in-memory `/__kv` store, a fake Ably REST publish endpoint, and per-route capability checks for the fake Ably hub (so a subscribe-only test token is actually refused publish/presence, matching real Ably behavior).

## Design notes / how the spec's requirements were met

- **Exactly one Admin, no registration, no way to self-promote**: the Admin
  is defined entirely by `MV_ADMIN_PASSWORD_HASH` / `MV_ADMIN_SESSION_SECRET`
  in the backend's environment — there is no sign-up endpoint, no "create
  account" anywhere, and no code path that issues a session except a
  correct password against that one hash. There is structurally no second
  Admin to create.
- **Never trust a frontend flag**: every mutating endpoint
  (`library-save`, `library-delete`) calls `admin.isAdmin(req)` itself,
  re-verifying the signed session cookie server-side, before doing anything
  — the UI's `isAdmin` boolean only controls which buttons are drawn; it
  grants nothing by itself. Proven in testing (below) by forging a cookie
  and calling the save endpoint directly over HTTP.
- **One central database, not localStorage**: the library lives in Vercel
  KV; proven in testing by clearing `localStorage` and reloading — the
  library (and the Admin's session) both survive, because neither ever
  lived in the browser.
- **Public read, no login required, same for everyone**: `library-list` has
  no auth check at all; proven by two completely independent browser
  profiles (one that logged in as Admin, one that never touched Admin)
  seeing the exact same published collection.
- **Live updates "where supported"**: Admin writes fire a best-effort Ably
  REST publish naming only the new version number (never the movie data
  itself); every client refetches `/api/library-list` on that signal. If
  Ably isn't configured, or the push doesn't arrive, the library is still
  correct the next time it's opened — nothing depends on the push for
  correctness, only for instant refresh.
- **No second video player**: one-click play calls the exact same
  `session.loadVideo(url)` used by the pre-existing Watch Together flow;
  the Cinema Player, sync, chat, fullscreen and subtitle systems are
  untouched.
- **Lazy live-connection**: the Admin "who am I" check and the live Ably
  subscription only start the first time a given player actually opens the
  library panel — not for every player on every visit to the Cinema Room —
  so Single Player sessions with no Ably configured, or sandboxes with no
  outbound network, never attempt a connection they don't need.

## Test Results (actual, from this session)

All tests were run locally against `tools/dev_api.js` (the project's
existing Vercel+Ably test stand-in, extended here with a fake KV store and
fake Ably REST publish endpoint) using Playwright.

**New test: `tools/test_admin_library.py` — 37 / 37 passing.** Covers, with
real HTTP calls and two independent browser profiles:

- Wrong admin password → 401, no cookie.
- Correct password → 200 + session cookie.
- Write endpoint with no cookie → 403. With a forged/garbage cookie → 403.
  With the real cookie → 200. (Server-side enforcement, not a UI flag.)
- A Single-Player profile (no co-op, never logs in) opens the library with
  no Admin controls visible anywhere.
- Wrong password in the login modal shows an error and grants nothing;
  correct password signs in and reveals the Admin Dashboard.
- Admin adds a movie via a Google Drive link — checked for
  accessibility/playability against the Drive stand-in *before* it can be
  saved; title auto-fills from Drive's file name.
- Subtitle upload: a non-subtitle file is rejected with a clear error; a
  real `.srt` file is read and converted.
- After clearing `localStorage` **and reloading**, the movie and the
  Admin's session both survive (proves the central database, not browser
  storage).
- Search by category, and the empty-search state.
- A second, completely independent browser (never logged in) sees the
  *same* published movie, with no Admin controls.
- Clicking the movie closes the library and starts playback in the
  existing Watch Together session/player — loads the real Drive video
  through the existing service worker (not Drive's preview iframe),
  autoplays, and applies the movie's own subtitle automatically.
- Admin edits the title → the second browser sees the new title **live,
  with no reload**.
- Delete asks for confirmation (Cancel keeps it, confirming deletes it) →
  the second browser sees it disappear **live, with no reload**.
- Signing out hides Admin controls again.
- No uncaught console/page errors anywhere in the run.
- Repeated wrong admin logins eventually get rate-limited (429) — run last
  in the script specifically so it can't contaminate the rate-limit bucket
  used by the earlier legitimate login steps.

**Full regression suite** (everything else in `tools/`) was re-run to
confirm nothing else broke:

| Suite | Result |
|---|---|
| `test_cinema.py` | 195/197 — the 2 failures are a pre-existing seek-bar mouse-drag flake unrelated to this feature (present before this change too) |
| `test_relay.py` | 51/51 |
| `test_cinema_drive.py` | 46/46 |
| `test_security_csp.py` | all passed (explicitly re-checks the Movie Library wiring and that opening it causes no CSP violations) |
| `test_security_xss.py` | all passed |
| `test_hud_neogeo.py` | 48/48 |
| `test_map.py` | 17/17 |
| `test_profile.py` | 15/15 |
| `test_seats.py` | all passed |
| `test_treadmill.py` | 57/57 |
| `test_chat_shortcuts.py` | 31/31 |
| `test_link.py` | 32/32 |
| `test_hevc.py` | all passed |
| `test_audio.py` | 61/61 |
| `test_breakables.py` | 55/55 |
| `test_farming.py` | 24/24 |
| `test_clothing.py` | 19/19 |
| `test_emotes.py` | 56/56 |
| `test_hall.py` | 49/50 — 1 failure ("dining/bed") in a file this feature never touches (`hall.js`); pre-existing |
| `test_mobile.py` | 58/59 — 1 failure ("phone Gaming Room arcade count") in `mobile.js`/`hall.js`, not touched by this feature; pre-existing |
| `test_ui_modern.py` | 23/24 — 1 failure ("toast/day banner") in `hud.js`, not touched by this feature; pre-existing |
| `test_weapons.py` | 19/20 — 1 failure ("ranged bow damage") in `weapons.js`, not touched by this feature; pre-existing |
| `test_arcade.py` | reproducibly hangs/fails after a "memory rematch turn order" assertion in the Arcade's Memory Lights game — `cinema/arcade*.js` was not touched by this feature; this is a pre-existing issue in that suite, not a regression introduced here |

None of the failing/hanging tests touch any file this feature changed —
each failure sits in a game system (housing furniture, mobile layout, the
HUD toast, melee/ranged weapon balance, the arcade's rematch turn order)
that this change never modified. I'm reporting them honestly rather than
omitting them, but they are not regressions from this work.

### One honest limitation

The KV REST calls and the Ably REST publish call were exercised against
local stand-ins built to match the real APIs' documented wire format
(`tools/dev_api.js`'s `/__kv` route and fake `/channels/.../messages`
endpoint) — this sandbox has no outbound network access to the real
Upstash or Ably services, so the very last mile (your actual Vercel KV
database, your actual Ably account) could not be exercised end-to-end from
here. Everything upstream of that — validation, auth, rate limiting, the
client logic, the UI, the Cinema Player integration — was tested for real.
