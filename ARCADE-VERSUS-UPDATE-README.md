# Arcade Versus + Connect Four — merged with your repo's new arcade cabinet

I pulled your latest repo (`fix update` / `9fad8b7 add game`) to build on top of it, like you asked.
Your own update (the full-screen CRT cabinet photo, `arcade/arcade_screen.js`, plus the new `minigames/`
pool and foosball) is what actually opens now when a player walks up to the blue cabinet and presses E —
`hall.js` tries `ArcadeShell` first. That means **the Versus/Board Games buttons I'd wired into the old
`cinema/littlejs_arcade.js` dialog had become unreachable in-game**, since that dialog no longer opens from
the cabinet at all. I moved them to where players actually are now: two new buttons right on your CRT
cabinet screen, next to "✕ Exit".

I verified this with a real in-game walk-up-and-press-E test (not just calling the module directly) —
confirmed the exact sequence works: press E → your cabinet photo opens → "⚔️ Versus" and "🎲 Board Games"
buttons are there → clicking either opens the booth, on top of the cabinet screen.

## What's included (everything from before, now wired into your current cabinet)

- **⚔️ Versus**: turn-based score battles across the 45 LittleJS games with a real score to compare.
- **🎲 Board Games → Connect Four**: fully networked, real two-browser head-to-head (own engine, not a
  puppeted copy of the vendored HTML — same approach as Tic-Tac-Toe). Checkers and the rest of the
  bundle's 7 board games are the natural next ones to add, not built yet.
- Both are reachable from the Exit/screen you already use — your pool and foosball tables are completely
  untouched, this doesn't touch those at all.

## Files in this zip

- `arcade/arcade_screen.js` — your file, with 2 new buttons + an edit to `close()` so a Versus/Board Games
  booth never gets left open behind a closed cabinet.
- `cinema/littlejs_arcade.js` — your file (the old dialog, now just a fallback if `ArcadeShell` is ever
  missing), with the same 2 buttons added, plus a real bug fix (see below).
- `cinema/littlejs_versus.js`, `cinema/littlejs_versus_games.js`, `cinema/board_games.js` — new, unchanged
  from last time.
- `index.html` — 3 new `<script>` tags.
- `tools/test_littlejs_versus.py`, `tools/test_board_games.py` — new tests, unchanged from last time.

## One real bug fixed along the way

`cinema/littlejs_arcade.js` had a check (`if (window.LittleJSVersus)...`) that can never actually be true:
these modules are declared with top-level `const`, which never becomes a `window` property (only `var` /
functions do) — so the check was always false. Fixed by checking the plain name instead. The exact same
bug still exists, untouched, in `cinema/arcade.js`, `cinema/tictactoe.js`, `cinema/neogeo.js`'s own
`CinemaUI.UI` modal patches, and in `hud.js`'s `window.Arcade`/`window.NeoGeo` checks — not fixed this
round (out of scope), just flagged in case "modal" behavior ever looks off there.

## One thing I found, did NOT fix, and want to flag honestly

Your repo already has `tools/test_littlejs_arcade.py` (from an earlier delivery) which simulates a player
pressing E at the cabinet and expects the old dialog (`#ljsx`) to open directly. I confirmed, by running it
against your repo exactly as it stood before I touched anything, that **this test was already failing
before my changes** — your own "add game"/"fix update" commits changed the cabinet to open `ArcadeShell`
(the CRT photo) instead, which this older test doesn't know about. I didn't rewrite that test this round
(it's pre-existing drift from your own change, not something this task asked me to fix), but wanted you to
know it's there rather than stay quiet about a failing test in your suite.

## Test results

- `tools/test_littlejs_versus.py`: **22/22**
- `tools/test_board_games.py`: **17/17**
- New real in-game check (walk to the cabinet, press E, click the buttons on your actual CRT screen):
  confirmed working, no console/page errors.
- Regression re-run, all clean: `test_tictactoe.py` 15/15, `test_seats.py` ALL PASSED.
