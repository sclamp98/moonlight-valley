# This round's changes: the blue cabinet, the Hall TV, and a few integration fixes found along the way

This delivery builds on top of what's already live on GitHub (commit `bf0126a`, the social-hub/piano/seats/
Tic-Tac-Toe delivery). It only contains what changed or is new **this round** — copy these files over the
matching ones in your repo (same folder structure), then delete the 5 old library files mentioned at the very
bottom if you haven't already.

## What you asked for

1. The **blue arcade cabinet** now opens the **LittleJS Arcade** — the full 50+-game bundle you sent
   (`LittleJSArcade-main.zip`), running unmodified in a sandboxed same-origin iframe (same technique the
   red Neo Geo cabinet already used for its emulator). It fully **replaces** what the blue cabinet showed before
   (Whack-a-Mole / Memory Lights / How Fast? / Tic-Tac-Toe).
2. The **Main Hall's TV** now opens the exact same "Watch Together" library + co-op synced playback the
   dedicated Cinema room's TV does — **right there in the Hall**, no need to go down to the basement any more.
3. **The red cabinet / Google Drive bundle is NOT in this delivery** — you said you don't have
   `arcade-games-master.zip` as a file to attach (only the Drive link, which I can't download from here: Drive
   isn't reachable from this sandbox). Send me the zip itself whenever you can and I'll wire it into the red
   cabinet the same way.

## 1. Blue cabinet → LittleJS Arcade

- **New:** `arcade-littlejs/` — the whole bundle, trimmed of dev-only files (`.github/`, `scripts/`, `test/`,
  `tools/`, config files) that aren't needed to run it. `LICENSE`/`README.md` kept for MIT attribution.
- **New:** `cinema/littlejs_arcade.js` — opens it in a sandboxed iframe when you press E at the blue cabinet
  (`✕ Exit` button or Escape closes it; the iframe is thrown away completely on close, nothing keeps running in
  the background). High scores are saved by the bundle itself in the browser's storage, so they persist across
  visits on the same device.
- **`hall.js`:** the blue cabinet's `arcade1` act now opens `LittleJSArcade` instead of the old menu; the red
  cabinet's `arcade2` is unchanged (still opens NeoGeo, waiting on your file).
- `cinema/arcade.js`/`cinema/tictactoe.js` (the old Whack-a-Mole/Memory/Reaction/Tic-Tac-Toe menu) are **not
  deleted** — just no longer reachable from any cabinet, in case you want them back on one later.
- **Found and fixed two small integration gaps while testing this:** the music-ducking and switch-on/off sound
  effects, and the mobile touch-controls hiding, both only recognized the *old* two cabinets (hardcoded CSS
  class checks) and would have missed the new one. Fixed in `audio.js` and `mobile.js`.
- **Found and fixed one real bug:** the iframe was grabbing keyboard focus the instant the launcher page loaded
  (before you'd even picked a game), which silently broke the Escape-to-exit shortcut. Fixed — the keyboard
  stays yours until you actually click into a game, same as the Neo Geo cabinet's own behavior.

## 2. Main Hall TV → full "Watch Together"

- **`hall.js`:** the TV's `act` changed from the old flavor-text-only `"tv"` to a new `"hall_tv"`, which opens
  `Cinema.ui.open()` — the exact same panel the dedicated Cinema room's TV opens. Also computes where the video
  should sit over the Hall TV's glass each frame (`renderHallRoom`), and clears that the moment you leave the
  Hall for anywhere else, so nothing is ever left floating on screen.
- **`cinema/room.js`:** one small, backward-compatible change to `Cinema.afterUpdate` so it shows the video over
  the Hall TV when you're joined to a session there; everywhere else (Gaming Room, outside) it behaves exactly
  as before.
- The dedicated Cinema room (basement) is **completely untouched** — its own TV, seating, and everything about
  it still works exactly as it did before this change; it's just no longer the *only* way to watch together.
- Starting a movie from the Hall TV and then wandering off to the Gaming Room, arcade, etc. pauses nothing by
  itself — you'd need to come back to a TV to control it, same as before; this just adds a second TV, it doesn't
  change how "Watch Together" itself works.

## Test results

- **New `tools/test_hall_tv.py`: 22/22** — two real browsers, a real WebRTC link, a movie started and joined
  from the Hall TV, play/pause sync, the player never leaving the Main Hall, `hallScreenRect` clearing on
  leaving, and the dedicated Cinema room confirmed still working exactly as before.
- **New `tools/test_littlejs_arcade.py`: 22/22** — opening/closing, the iframe actually loading real content, no
  broken asset paths, keyboard isolation, the Escape-focus fix, re-opening builds a fresh iframe, leaving the
  room closes it cleanly, and NeoGeo/Arcade.js confirmed untouched.
- **Updated for the cabinet swap** (now correctly testing the *new* blue-cabinet behavior, and still exercising
  the still-shipped-but-unreachable Arcade.js/Tic-Tac-Toe code directly so a regression there wouldn't go
  unnoticed): `tools/test_arcade.py` **71/73**, `tools/test_hud_neogeo.py` **48/48**, `tools/test_audio.py`
  **61/61**, `tools/test_mobile.py` **58/59**.
- **Full regression re-run, nothing else touched:** `test_cinema` 195/197, `test_social` 28/28, `test_tictactoe`
  15/15, `test_seats` ALL PASSED, `test_hall` 49/50, `test_security_csp`/`test_security_xss` ALL PASSED,
  `test_relay` 51/51.
- All the numbers below 100% are **pre-existing failures already present before this round's changes**
  (two timing-sensitive reaction/rematch-order flakes in `test_arcade.py`, and the same handful of long-standing
  ones — hall dining/bed, a mobile arcade-count assumption, a UI toast banner, a weapons-bow-damage check — that
  showed up in every previous delivery too). None of them are in code this round touched.

## Still outstanding

- **The red cabinet** is waiting on `arcade-games-master.zip` itself (not just the Drive link) — send it over
  whenever you can and I'll do the same swap for it.
- From an earlier message: `cinema/library.js`, `cinema/library_ui.js`, `tools/test_library.py`,
  `tools/fixtures/library_test.srt`, and `LIBRARY-CHANGES-README.md` are old, unused files from before the admin
  movie library — safe to delete from GitHub whenever you get a chance, no rush.
