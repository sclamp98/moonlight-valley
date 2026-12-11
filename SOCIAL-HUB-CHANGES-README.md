# Landing Page + Social Hub + Piano + Arcade — changed/new files

IMPORTANT: this zip supersedes the earlier "moonlight-valley-social-hub.zip" I sent you — it looks like
that one hasn't been applied to your live repo yet, so this zip contains the WHOLE feature (landing page,
Social Hub, Navigator, piano) plus everything from this message's fixes, all together. You only need to
apply this one zip; you don't need the earlier one at all.

## What's fixed/added just now (this message's requests)

1. **Piano "closeup" fixed** — the on-screen keyboard was a big 720px-wide bar docked at the bottom of the
   screen that blocked a lot of the view. It's now a small, minimal strip (about a third the size), slightly
   see-through until you hover/use it, so it stops feeling like a closeup and reads as a small HUD control.
2. **Sideways sitting removed everywhere** — sofas, armchairs and beanbags used to show the farmer sitting
   side-on (facing a partner on the next seat). Every seat in the house now only ever sits "front" (facing
   you) or "back" (facing whatever it's in front of, like the piano stool or the gaming chair) — no more
   sideways poses, anywhere.
3. **Navigator made minimal** — it used to be an always-visible list of 4 buttons. It's now a single small
   "🧭 Fast Travel" button; click it and the 4 destinations (Piano / Arcade / Treadmill / Cinema) pop out,
   pick one (or click the button again, or click anywhere else) and it tucks back away.
4. **A 4th arcade mini-game: Tic-Tac-Toe** — alongside Whack-a-Mole / Memory Lights / How Fast?, the Arcade
   cabinet now has a Tic-Tac-Toe card: play solo against a simple computer opponent, or challenge your
   co-op partner to a live head-to-head (moves appear on their screen instantly, with rematches that
   alternate who goes first). This one needed its own small engine (`cinema/tictactoe.js`) rather than
   reusing the other 3 games' machinery, because those all work by both players simulating the same timed
   schedule and comparing a final score — a great fit for a reflex game, but turn-based games need moves
   exchanged live, one at a time, which is a different shape. It rides the exact same co-op connection as
   everything else (no new servers, no new accounts).
   - I did **not** build the other 3 games you picked (Connect Four, Air Hockey/Pong, Simon-Says) in this
     pass — each is its own sizable build (Connect Four is a close cousin of Tic-Tac-Toe and would be
     quick to add next; Air Hockey/Pong needs real-time physics sync, a different design again; Simon-Says
     needs new pattern-generation code). Happy to build any/all of these next — just say the word.

## Changed files
- `hall.js` — the SEAT_VIEW table (which seats use which sitting pose) no longer has any "side" entries;
  everything is "front" or "back" now.
- `cinema/piano.js` — just the CSS: the keyboard panel is much smaller.
- `cinema/arcade.js` — the Arcade menu grid gets a 4th card for Tic-Tac-Toe.
- `index.html` — one new `<script src="cinema/tictactoe.js">` tag.
- `profile.js`, `social.js` — unchanged since the last delivery (included here only because, per the note
  above, the earlier zip doesn't look like it's live yet).

## New files
- `cinema/tictactoe.js` — the Tic-Tac-Toe engine: board, simple AI, challenge/accept, move exchange,
  rematches, all over the existing co-op link.
- `tools/test_tictactoe.py` — automated test for it (solo + head-to-head).
- (everything else here — `social.js`, `cinema/piano.js`, `assets/audio/piano/*`, `tools/test_social.py` —
  is unchanged from the earlier delivery, just included again so this zip is complete on its own.)

## Test results (just run, against this exact code)
- **`tools/test_tictactoe.py` (new): 15 / 15** — the Arcade menu's 4th card; starting solo and reaching a
  finish without errors; Play Again resets the board; a live two-browser head-to-head (same fake-relay test
  harness `test_relay.py` uses) proving the challenge/accept handshake, moves arriving instantly on the
  partner's screen, a malformed/illegal move message being silently ignored rather than crashing anything,
  and both players' boards agreeing on the exact same final position.
- **`tools/test_social.py` (re-run with the new checks added): 28 / 28** — covers everything from before
  plus: the Navigator is collapsed by default and expands/collapses correctly, the piano panel is
  confirmed small (under 420px wide), and every seat in both rooms is confirmed "front" or "back" only.
- Full existing regression suite re-run, to confirm nothing else broke:
  `tools/test_hall.py` 49/50, `tools/test_seats.py` ALL PASSED, `tools/test_cinema.py` 195/197,
  `tools/test_mobile.py` 58/59, `tools/test_relay.py` 51/51 — all exactly matching this project's
  established pre-existing-failure baselines.

## To add this to your repo
Copy these files over your current ones (same folder structure as this zip), keeping everything else as-is.
