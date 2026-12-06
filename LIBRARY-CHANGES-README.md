# Moonlight Valley — Personal Cinema Library System

A Netflix-style Movie Library inside the existing Cinema Room: browse posters, search, add your own movies
(Google Drive or a direct video link), configure subtitles, and play any of them with one click — straight
into the **same** Cinema Player and multiplayer sync that already exists. No second player, no second
networking layer, no new backend.

Copy these files over your project (folder structure is kept).

## Files changed

| File | Change |
|---|---|
| `cinema/library.js` | **new** — data, storage, search/sort/categories, My Library vs Room Library, Room Library sync over the existing co-op link |
| `cinema/library_ui.js` | **new** — the whole streaming-style UI (library grid, Add/Edit sheet, subtitle settings), mounted inside the existing `#cin-stage` |
| `cinema/core.js` | modified — `parseDirectVideo()` (format-checks a direct video URL), `validateLibMovie()` (never-trust-the-wire validator for Room Library records) |
| `cinema/providers.js` | modified — a new `DirectVideoProvider` (plain `<video>` adapter for direct links), registered after NetMirror so its own honest "unsupported" explanation still wins for NetMirror links |
| `cinema/net.js`, `cinema/relay.js` | 1 line each — `link.roomKey` (namespaces the Room Library per invite code; `"local"` for the direct P2P link) |
| `cinema/room.js` | modified — creates the Library store/UI, puts its button in the existing Watch Together panel header, and applies a movie's own subtitles + tracks "Continue Watching" progress for **whoever** ends up watching (including a partner whose video simply arrived through the ordinary sync) |
| `cinema/ui.js` | modified (12 lines) — the Library is now one more overlay the existing fullscreen/Escape/`modal` logic knows about (same pattern as Chat and Co-op) |
| `index.html` | modified — 2 new `<script src>` lines |
| `vercel.json` | modified — CSP `img-src`/`media-src`/`connect-src` widened to any `https:` origin (see "Security" below); nothing else touched |
| `SECURITY.md` | modified — documents the CSP change and the Library's trust boundaries |
| `tools/test_library.py` | **new** — 41-check end-to-end Playwright test for the whole feature |
| `tools/fixtures/library_test.srt` | **new** — subtitle fixture used by the test |
| `tools/test_cinema.js` | modified (1 line) — a pre-existing unit test's expected object now includes the pre-existing `ot` (outfit) field it had drifted from |
| `tools/test_cinema_drive.py` | modified (1 line) — `CinemaProviders.syncable()` now correctly expects `"youtube,gdrive,direct"` |
| `tools/test_security_csp.py` | modified — its negative control is now "plain-http image blocked" instead of "foreign-https-host image blocked" (https images are allowed on purpose now), plus two new checks that the Library itself causes no CSP violations |

Nothing else was touched: no game file, no other room, no save format, no existing cinema message type.

## What you get

**1. Library button & browsing** — a "📚 Library" button sits in the existing Watch Together panel header.
Clicking it closes that panel and opens a full-screen, dark streaming-style library: poster grid, a live
search bar, category filter, a "Recently Added" shelf, and a "Continue Watching" shelf (per-movie resume
position, saved locally, never synced — it's personal).

**2. Adding movies** — "Add Movie" opens a sheet with two sources:
- **Google Drive**: paste a share link → the game checks it's actually a playable video file (same
  `cinema/gdrive.js` metadata check the existing "paste a link" flow already uses) **before** it can be saved,
  and auto-fills the title from Drive's own file name. A share/preview link is never claimed to be directly
  playable — it's verified first, and a bad/expired/inaccessible/non-video file is reported with the same
  readable errors the existing Drive flow gives.
- **Direct Video Link**: a plain `https://…/movie.mp4` (`.mp4`/`.webm`/`.ogg`/`.mov`). This is a new,
  additive video provider (`DirectVideoProvider`) — a plain `<video>` element, same shape as every other
  provider adapter. It's a *format* check, not an accessibility guarantee (no server exists to probe someone
  else's host from here); a link that 404s, is CORS-blocked, or uses an unsupported codec is reported by the
  player itself when it actually tries, never silently claimed to work. Pasting a Drive or YouTube link into
  this field is redirected to the right field instead of accepted.

Title, description, poster (upload an image or paste a URL), category, optional release year, and subtitles
are all editable in the same sheet.

**3. Subtitles** — upload a `.srt`/`.vtt` or paste a subtitle URL, pick a language, and toggle it on/off, per
movie. This reuses the exact conversion the cinema's existing "CC Subtitles" button already uses
(`CinemaCore.srtToVtt`) and the exact same player hook (`adapter.addSubtitles`) — so subtitles behave
identically to how they always have (drawn by the `<video>` itself, follow play/pause/seek/fullscreen).

**4. One-click playback** — clicking a card closes the library, calls the **same** `session.loadVideo()` the
manual "paste a link" box already calls, applies the movie's subtitle, and plays — all through the existing
Cinema Player/session. It syncs with the partner exactly as before: whoever didn't click gets the video
through the ordinary `cin:state` message, and also gets that movie's own subtitles + progress tracking
automatically (handled in `cinema/room.js`, by reading the player — it never issues a command of its own, so
it can never conflict with the sync it's riding along with).

**5. Search** — live, by title/category/description/year. No results → a clean empty state with its own "Add
Movie" button.

**6. Management** — edit, change poster, replace the video link, add/replace subtitles, delete (with a
confirm-in-place step, not a native `confirm()`), categories, and sort by title or recently-added.

**7. My Library vs. Room Library** — "My Library" is personal and local-only (never leaves the browser; can
hold an uploaded poster image and an uploaded subtitle file). "Room Library" is shared with whoever is linked
in co-op *right now*, synced over the **same existing link** the cinema session already uses for
`cin:state`/chat/position (Ably relay in production, the direct WebRTC link on `localhost` — see
`README-MIGRATION.md`). New messages: `lib:add`, `lib:remove`, `lib:reqAll`, `lib:all` — same "never trust the
wire" validation discipline as every existing message (`CinemaCore.validateLibMovie`). A shared movie appears
for the partner live, no refresh. Only the player who actually added a Room Library movie (checked against the
real sending connection id, never a claimed field — a forged message can't fake this) may edit or delete it;
anyone else sees a "Save to My Library" option instead of edit/delete controls.

## Honest limitations

- **No database.** Exactly like the rest of this game's co-op (see `README-MIGRATION.md`'s "Design: no
  database"), the Room Library lives in each player's own browser and stays live-synced while you're linked
  together; if neither browser still has it, it's gone. This was a deliberate reuse of the existing
  architecture, not a shortcut — building a real backend/database was explicitly out of scope ("use the
  existing backend and multiplayer architecture where appropriate").
- An uploaded poster image or uploaded subtitle *file* stays in "My Library" only — too large for a co-op wire
  message (Ably/WebRTC both cap message size). A Room Library movie's poster/subtitle must be a URL. This is
  enforced in code (`cinema/core.js`'s `validateLibMovie`, `cinema/library.js`'s size check before sending),
  not just documented.
- A Direct Video Link's *playability* can only ever be verified by actually trying to play it (no server to
  probe another host from); this sandbox has no public https test-video host to exercise that end-to-end, so
  only its link-format validation/rejection was tested live (see Testing below). Google Drive and YouTube
  one-click playback (including real streaming, real metadata, and Room Library live sync) were fully
  exercised.

## Security

- **No new secret anywhere.** Google Drive access for a Library movie goes through the exact same client-side
  OAuth flow as before (`cinema/gdrive.js`) — no server, no client secret, same as the rest of this game's
  Drive integration.
- `vercel.json`'s Content-Security-Policy `img-src`/`media-src`/`connect-src` were widened from a fixed host
  list to any `https:` origin, because a player's own poster image, direct video link, or subtitle URL can
  legitimately be hosted anywhere — there's no fixed list of "supported" hosts to allow instead. `script-src`,
  `frame-src`, `object-src`, and `frame-ancestors` are **untouched**: a pasted URL can only ever be fetched as
  image/video/subtitle data, never executed as script or framed in. Plain `http:` stays blocked. This is the
  same trade the existing policy already made for Google/YouTube/Ably, extended to arbitrary player-supplied
  media links (details in `SECURITY.md`).
- Every Room Library message is re-validated on arrival (shape, length, URL scheme, provider id) and ownership
  is checked against the real sending connection, never a claimed field — one player cannot edit or delete the
  other's shared movie, including by a forged message (tested, see below).

## Testing

Ran against the real, current GitHub repo (`sclamp98/moonlight-valley`, commit `7d6b778`), not an old zip.

**New: `python tools/test_library.py` — 41/41 passed.** Two real browsers joined by a real WebRTC data
channel (same mechanism as the existing `tools/test_cinema.py`), plus the same local stand-in Google Drive API
+ test video `tools/test_cinema_drive.py` already uses (this sandbox can't reach real Google/YouTube/Drive).
Covers, end to end: opening/closing the library without disturbing game input; live search (title + category);
empty-state; Add Movie with Drive (accessibility check before save, title auto-fill from Drive's real
metadata, subtitle upload+conversion); one-click play (closes library → same existing session loads the real
Drive video through the existing streaming service worker, not Drive's preview iframe → autoplay → subtitle
auto-applied); partner sync (told a video is playing, joins, full existing play/pause/seek/speed sync
preserved); a plain YouTube link pasted the old way still works, untouched; Continue Watching progress +
resume; edit; delete-with-confirmation (including Cancel); Room Library live propagation to the partner with
no page reload; authorization (partner has no edit/delete on someone else's shared movie, including a direct
forged-message attempt — refused); copying a shared movie into "My Library"; the real owner's delete
propagating live; and Direct Video Link's format validation/rejection (Drive-link-redirect, no-extension,
plain-http).

**Full regression, run after the Library changes, against the same repo:**

| Suite | Result |
|---|---|
| `tools/test_cinema.js` (pure logic) | 23/23 passed |
| `tools/test_cinema.py` | 195/197 — the 2 failures are a **pre-existing** seek-bar-drag timing assertion, confirmed still failing the same way on a freshly cloned, completely unmodified copy of the repo on a separate port; unrelated to this feature |
| `tools/test_cinema_drive.py` | 46/46 passed (after fixing the one stale assertion listed above) |
| `tools/test_relay.py` (Ably-backed co-op) | all passed |
| `tools/test_security_csp.py` | all passed (incl. 2 new Library-specific checks) |
| `tools/test_security_xss.py` | all passed |
| `tools/test_link.py` | all passed |
| `tools/test_chat_shortcuts.py` | all passed |
| `tools/test_hevc.py` | all passed — HEVC/H.265 playback is untouched and still works |
| `tools/test_arcade.py` | 2 pre-existing, unrelated failures (memory-game turn order, reaction-time timing) — arcade.js was not touched by this change |
| `tools/test_audio.py` | 1 pre-existing, unrelated failure (one sound-effect loudness assertion) — audio.js was not touched |
| `tools/test_hall.py` | 1 **pre-existing, previously documented** failure (dining/bed slot count) — hall.js was not touched by this change |
| `tools/test_mobile.py` | 1 **pre-existing, previously documented** failure (arcade-machine count on phone layout) — not touched by this change |
| `tools/test_breakables.py`, `test_clothing.py`, `test_farming.py`, `test_weapons.py` (need a manually-started `python3 -m http.server 8123` first, per their own docstring) | all passed |
| `tools/test_emotes.py`, `test_hud_neogeo.py`, `test_map.py`, `test_profile.py`, `test_seats.py`, `test_treadmill.py`, `test_ui_modern.py` | all passed |

Every failure above was individually re-run in isolation and, where it predates this change, reproduced
against an unmodified fresh clone of the repo to confirm it is not something this feature introduced.

**Not tested (and said plainly, not glossed over):** a Direct Video Link's actual streaming playback —
this offline sandbox has no public `https` test-video host to point one at. Its link validation and the
provider's error handling (unsupported codec, network error, blocked by CORS) were written to the same
pattern as the already-tested Drive/YouTube adapters and exercised for format-rejection, but not for a real
successful stream.
