# General emoji wheel + instant chat (not just cinema) — changes

## What this delivers (from your request)
> "(i) is the button that shows you the emoji wheel which you can also change emoji and when press i you
> can select emoji and the person will receive it. (C) will be instant chat not only in cinema but
> generally also."

- **"I"** now opens/closes a quick-reaction wheel from **anywhere in the Social Hub** (Main Hall, Gaming
  Room, Cinema, sitting, standing, walking around) — not just while watching a movie any more. Picking an
  emoji floats it on screen for both you and your partner, exactly like before.
- **"C"** now opens/closes **instant chat** the same way, from anywhere in the Social Hub — not gated to
  "watching" any more either.
- The wheel is **customizable**: click the ✏️ pencil button at the end of the wheel to open a bigger
  palette (24 emoji) and pick up to 6 for your own wheel. Your choice is remembered on your device
  (localStorage) and survives a reload. It's purely a personal display preference — your partner can pick a
  completely different 6, and either of you can still receive any reaction from the full palette, never
  just the other person's current 6.

## Why "C"/"I" only do this in the Social Hub, not Classic Farm mode
Classic Farm mode already uses **"C" for Cooking** and **"I" for Inventory** — real, long-standing features
with their own panels. The Social Hub (the map-free, farm-free hangout mode from the landing page's "Play"
button) has neither of those, so there's nothing for the new keys to collide with there. In Classic Farm
mode, neither key was touched at all: "C" still opens Cooking and "I" still opens Inventory exactly as
they always have, proven by a regression test that presses both keys there and confirms it.

## How it works (and why it was a small change)
The chat panel, the floating reaction button, and the "💬 Chat" button that's always visible once you're
linked up were **already built as game-wide DOM elements** from an earlier delivery — they just weren't
reachable by keyboard outside of "watching a movie," and the reaction button's visibility check didn't know
about the Social Hub. So this was mostly about widening a few existing gates, not building a parallel
system:
- `cinema/ui.js` — the "C"/"I" keydown handler (`_ks`) and the reaction button's visibility check
  (`_syncReactBtn`) now also open up whenever `Social.active` is true, in addition to the existing
  "watching" cases (panel open / fullscreen / sitting on the cinema sofa).
- `cinema/room.js` — one new line in the per-frame `afterUpdate` so the reaction button appears the
  instant the Social Hub starts, not only after the next connect/reconnect event.
- `cinema/core.js` — `REACTIONS_ALL`, a bigger curated 24-emoji palette the customize grid picks from.
  `validateReact` now checks against this full palette (not just the sender's own wheel) on both ends, so
  two players with different customized wheels can still always understand each other's reactions. Nothing
  outside this allow-list is ever accepted from a peer, same strict validation discipline as before.
- `cinema/ui.js` — the customize grid itself (`#cin-react-edit`), `_loadMyReacts`/`_saveMyReacts`
  (localStorage, best-effort — never blocks the feature if storage is unavailable), and
  `_toggleMyReact` (adds/removes an emoji, capped at 6, no-op past the cap rather than erroring).

## Files changed
- `cinema/core.js` — `REACTIONS_ALL` palette; `validateReact` checks the full palette.
- `cinema/ui.js` — widened "C"/"I" gating for the Social Hub; the customizable reaction wheel (UI, storage,
  toggle logic); updated outside-click/Escape/cleanup lists to include the new `#cin-react-edit` element.
- `cinema/room.js` — one line so the reaction button syncs every frame, not just on reconnect.
- `tools/test_general_social.py` (new) — 32 checks, two real browsers: Classic Farm mode's "C"/"I" are
  untouched; the Social Hub's "C"/"I" work from the Main Hall AND the Gaming Room (not just the Cinema);
  the customize grid adds/removes/caps at 6; the choice survives a reload; a customized (non-default)
  reaction still reaches the partner; a value outside the allow-list is still rejected.
- `tools/test_chat_redesign.py` — one line updated: the reaction-wheel check now excludes the new ✏️
  customize button when comparing against the default reaction set (it was never a reaction itself).

## Test results
- New test: **32/32** (real two-browser run).
- `test_chat_redesign.py` (the cinema-only chat/reactions suite this builds on): re-run clean, **28/28**.
- Also re-ran clean, unaffected: `test_cinema` (195/197, same as always), `test_social` (28/28),
  `test_seats` (ALL PASSED), `test_tictactoe` (15/15), `test_littlejs_versus` (25/25),
  `test_board_games` (20/20), `test_security_csp` (ALL PASSED), `test_relay` (51/51).
- `test_hall.py` (44/50) and `test_mobile.py` (crashes partway through) both still show the same failures
  I confirmed by running them against a completely untouched fresh clone of your repo, with none of this
  change applied — proving they're pre-existing and unrelated to this delivery (the mobile one traces back
  to your own arcade-cabinet update changing how the arcade opens, which the mobile test's selectors
  haven't caught up with yet — flagged before, still not fixed, out of scope for this change).

## Not done yet (your original list)
Still outstanding from your combined request: networking foosball & pool as real two-device play, the
cinema fullscreen cleanup (hiding link/paste options while fullscreen) + a new "F" fullscreen-toggle key,
and the full mobile overhaul (joystick, landscape lock, auto room-entry, hold-to-open emoji wheel, Esc +
click-away closing on every mobile panel). Also still open: the "few problems" you mentioned with
Versus/Connect Four that we agreed to come back to after this.
